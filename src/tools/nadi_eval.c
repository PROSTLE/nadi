/*
 * nadi_eval - the honest scoreboard.
 *
 * Flies N randomised missions faster than real time. In each mission the
 * PLANT is a slightly different engine (unit-to-unit variation), sensors are
 * noisy, and a random fault (or none) starts at a random time and grows at a
 * random rate. The onboard TWIN only knows the nominal engine and the pilot
 * inputs. We compare when Nadi raises an ALERT against when the classic
 * redline alarm fires, and count false alarms on healthy missions.
 *
 *   nadi_eval [-n runs] [-s first_seed] [-c runs.csv] [-f features.csv]
 *
 * Seeds 1..N are the test set. The classifier is trained on seeds >= 100000
 * (see tools/train_classifier.py), so test missions are never seen in
 * training.
 */
#include "../core/engine_model.h"
#include "../core/scenario.h"
#include "../core/detector.h"
#include "../core/diag.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>

struct run_result {
    int    fault;
    double onset, ramp;
    double alert_t, redline_t;
    int    alert_ch, redline_ch;
    int    diag_at_alert, diag_at_30;
    double sev_at_alert;
};

static int cmp_d(const void *a, const void *b)
{
    double x = *(const double *)a, y = *(const double *)b;
    return (x > y) - (x < y);
}

static void run_one(uint64_t seed, int fault, struct run_result *rr, FILE *feat)
{
    struct nadi_scenario sc;
    nadi_scenario_make(&sc, seed, fault);

    uint64_t rng = seed * 7919 + 17;
    struct nadi_params plant_p, twin_p;
    nadi_params_nominal(&plant_p);
    nadi_params_nominal(&twin_p);
    nadi_params_perturb(&plant_p, &rng, 0.03);

    struct nadi_inputs in;
    nadi_scenario_inputs(&sc, 0.0, &in);
    struct nadi_state ps, ts;
    nadi_state_init(&ps, &in);
    nadi_state_init(&ts, &in);

    struct nadi_detector det;
    nadi_det_init(&det);
    struct nadi_diag dg;
    nadi_diag_init(&dg);

    memset(rr, 0, sizeof *rr);
    rr->fault = sc.fault;
    rr->onset = sc.fault_onset_s;
    rr->ramp = sc.fault_ramp_s;
    rr->diag_at_alert = rr->diag_at_30 = -1;

    long steps = (long)(sc.duration_s / NADI_DT);
    double meas[NADI_NCH], twin[NADI_NCH];
    for (long k = 0; k < steps; k++) {
        double t = k * NADI_DT;
        nadi_scenario_inputs(&sc, t, &in);
        double sev = nadi_scenario_severity(&sc, t);
        struct nadi_fault_effects fx;
        nadi_fault_effects(sc.fault, sev, &fx);

        nadi_step(&ps, &plant_p, &in, &fx);
        nadi_observe(&ps, &fx, meas);
        for (int c = 0; c < NADI_NCH; c++)
            meas[c] += nadi_noise_sigma[c] * nadi_rand_n(&rng);

        /* the twin sees the same inputs, plus a noisy OAT probe */
        struct nadi_inputs tin = in;
        nadi_step(&ts, &twin_p, &tin, NULL);
        nadi_observe(&ts, NULL, twin);

        if (!nadi_det_feed(&det, t, in.oat_c, ts.turbo_sat, meas, twin)) continue;

        if (det.level == LVL_ALERT) {
            nadi_diag_update(&dg, &det);
            if (rr->diag_at_alert < 0) {
                rr->diag_at_alert = dg.cls;
                rr->sev_at_alert = sev;
            }
            if (rr->diag_at_30 < 0 && t >= det.alert_t + 30.0)
                rr->diag_at_30 = dg.cls;
            /* features for training: from alert to +120 s */
            if (feat && sc.fault != F_NONE && t <= det.alert_t + 120.0
                && det.alert_t >= sc.fault_onset_s) {
                fprintf(feat, "%d", sc.fault);
                double f[NADI_FEAT];
                nadi_diag_features(&det, f);
                for (int i = 0; i < NADI_FEAT; i++) fprintf(feat, ",%.5f", f[i]);
                fprintf(feat, "\n");
            }
        }
        /* stop a little after both alarms have fired */
        if (det.alert_t >= 0 && det.redline_t >= 0 &&
            t > fmax(det.alert_t, det.redline_t) + 35.0)
            break;
    }
    rr->alert_t = det.alert_t;
    rr->alert_ch = det.alert_ch;
    rr->redline_t = det.redline_t;
    rr->redline_ch = det.redline_ch;
}

int main(int argc, char **argv)
{
    int n = 210;
    uint64_t s0 = 1;
    const char *runs_csv = NULL, *feat_csv = NULL;
    int only = -1;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "-n") && i + 1 < argc) n = atoi(argv[++i]);
        else if (!strcmp(argv[i], "-s") && i + 1 < argc) s0 = strtoull(argv[++i], 0, 10);
        else if (!strcmp(argv[i], "-c") && i + 1 < argc) runs_csv = argv[++i];
        else if (!strcmp(argv[i], "-f") && i + 1 < argc) feat_csv = argv[++i];
        else if (!strcmp(argv[i], "-F") && i + 1 < argc) only = atoi(argv[++i]);
        else { fprintf(stderr, "usage: %s [-n runs] [-s seed] [-c runs.csv] [-f feat.csv] [-F fault_id]\n", argv[0]); return 2; }
    }
    FILE *rc = runs_csv ? fopen(runs_csv, "w") : NULL;
    FILE *fc = feat_csv ? fopen(feat_csv, "w") : NULL;
    if (rc) fprintf(rc, "seed,fault,onset_s,ramp_s,nadi_alert_s,nadi_channel,redline_s,redline_channel,lead_s,diag_at_alert,diag_at_30s,severity_at_alert\n");

    /* balanced: runs cycle through none + every fault */
    int per[NADI_NFAULT] = {0}, fa_healthy = 0, healthy = 0, fa_early = 0;
    int det_ok[NADI_NFAULT] = {0}, red_ok[NADI_NFAULT] = {0}, both[NADI_NFAULT] = {0};
    int nadi_only[NADI_NFAULT] = {0}, diag_ok[NADI_NFAULT] = {0}, diag30_ok[NADI_NFAULT] = {0};
    int sensor_false_redline = 0;
    double *delay = calloc(n, sizeof(double)), *sevs = calloc(n, sizeof(double)); int nd = 0;
    double *leads = calloc(n, sizeof(double)); int nl = 0;
    double *flead[NADI_NFAULT]; int nfl[NADI_NFAULT] = {0};
    for (int f = 0; f < NADI_NFAULT; f++) flead[f] = calloc(n, sizeof(double));

    for (int i = 0; i < n; i++) {
        uint64_t seed = s0 + i;
        int fault = only >= 0 ? only : i % NADI_NFAULT;
        struct run_result r;
        run_one(seed, fault, &r, fc);
        per[fault]++;
        double lead = (r.alert_t >= 0 && r.redline_t >= 0) ? r.redline_t - r.alert_t : NAN;
        if (rc) fprintf(rc, "%llu,%s,%.0f,%.0f,%.0f,%s,%.0f,%s,%.0f,%s,%s,%.3f\n",
                        (unsigned long long)seed, nadi_fault_name[fault], r.onset, r.ramp,
                        r.alert_t, r.alert_ch >= 0 ? nadi_ch_name[r.alert_ch] : "",
                        r.redline_t, r.redline_ch >= 0 ? nadi_ch_name[r.redline_ch] : "",
                        lead,
                        r.diag_at_alert >= 0 ? nadi_fault_name[r.diag_at_alert] : "",
                        r.diag_at_30 >= 0 ? nadi_fault_name[r.diag_at_30] : "",
                        r.sev_at_alert);
        if (fault == F_NONE) {
            healthy++;
            if (r.alert_t >= 0) fa_healthy++;
            continue;
        }
        if (r.alert_t >= 0 && r.alert_t < r.onset) { fa_early++; continue; }
        if (r.alert_t >= 0) {
            det_ok[fault]++;
            delay[nd] = r.alert_t - r.onset; sevs[nd++] = r.sev_at_alert;
            if (r.diag_at_alert == fault) diag_ok[fault]++;
            if (r.diag_at_30 == fault) diag30_ok[fault]++;
        }
        if (r.redline_t >= 0 && r.redline_t >= r.onset) red_ok[fault]++;
        if (fault == F_EGT_SENSOR_DRIFT && r.redline_t >= 0) sensor_false_redline++;
        if (r.alert_t >= 0 && r.redline_t >= 0) {
            both[fault]++;
            if (fault != F_EGT_SENSOR_DRIFT) leads[nl++] = lead;
            flead[fault][nfl[fault]++] = lead;
        }
        if (r.alert_t >= 0 && r.redline_t < 0) nadi_only[fault]++;
    }

    printf("\nNadi evaluation: %d missions (seeds %llu..%llu), 30 min each\n",
           n, (unsigned long long)s0, (unsigned long long)(s0 + n - 1));
    printf("Healthy missions: %d, false ALERTs: %d\n", healthy, fa_healthy);
    printf("Fault missions with an ALERT before the fault began: %d\n\n", fa_early);
    printf("%-26s %4s %8s %8s %9s %12s %9s %9s\n", "fault", "runs", "Nadi", "redline",
           "only Nadi", "median lead", "diag@alert", "diag@+30s");
    for (int f = 1; f < NADI_NFAULT; f++) {
        double med = NAN;
        if (nfl[f]) { qsort(flead[f], nfl[f], sizeof(double), cmp_d); med = flead[f][nfl[f] / 2]; }
        printf("%-26s %4d %8d %8d %9d %10.0f s %6d/%-3d %6d/%-3d\n", nadi_fault_name[f], per[f],
               det_ok[f], red_ok[f], nadi_only[f], med, diag_ok[f], det_ok[f], diag30_ok[f], det_ok[f]);
    }
    if (nl) {
        qsort(leads, nl, sizeof(double), cmp_d);
        int pos = 0; for (int i = 0; i < nl; i++) if (leads[i] > 0) pos++;
        printf("\nEngine faults where both fired: %d. Nadi first in %d. Lead time p25/median/p75: %.0f / %.0f / %.0f s\n",
               nl, pos, leads[nl / 4], leads[nl / 2], leads[(3 * nl) / 4]);
    }
    if (nd) {
        qsort(delay, nd, sizeof(double), cmp_d);
        qsort(sevs, nd, sizeof(double), cmp_d);
        printf("Detection delay after fault onset, median: %.0f s; fault severity at detection, median: %.0f%%\n",
               delay[nd / 2], 100.0 * sevs[nd / 2]);
    }
    printf("EGT sensor drift missions where the redline baseline raised a (false) engine alarm: %d/%d\n",
           sensor_false_redline, per[F_EGT_SENSOR_DRIFT]);
    if (rc) fclose(rc);
    if (fc) fclose(fc);
    return 0;
}
