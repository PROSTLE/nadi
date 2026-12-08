/*
 * nadi_baseline - does the physics twin earn its place?
 *
 * Runs the same randomised missions as nadi_eval with three monitors side by
 * side, all fed the same noisy sensors:
 *
 *   twin       Nadi: the physics twin's prediction -> detector (CUSUM)
 *   learned    a data-driven model in place of the twin: ridge regression
 *              from the same pilot inputs (with filtered copies, so it can
 *              follow lags) to each sensor, trained offline on 300 healthy
 *              fleet flights. Everything after the prediction is identical:
 *              same per-engine calibration, same CUSUM, same thresholds.
 *   mlp        the same, with a small neural network (17-64-8, tanh)
 *              instead of the linear model
 *   redline    fixed limits, what engine monitors do today
 *
 * Modes
 *   nadi_baseline -m fit  -n 300 -s 300000 -o fit.csv
 *       healthy flights, 1 Hz rows of model inputs + measured sensors,
 *       for tools/baseline_compare.py to fit the ridge model
 *   nadi_baseline -m eval -w ridge.txt -W mlp.txt -n N -s SEED -o rows.csv -r runs.csv
 *       missions; per mission and monitor the detection scores, and
 *       classifier features from alert to +120 s (twin, learned, raw)
 */
#include "../core/engine_model.h"
#include "../core/scenario.h"
#include "../core/detector.h"
#include "../core/diag.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* model inputs for the learned model: pilot inputs, a few nonlinear terms and
   low-pass copies (tau 5 s, 60 s, 300 s) so slow thermal channels can be
   followed. NX includes the constant. */
#define NTAU 3
static const double taus[NTAU] = { 5.0, 60.0, 300.0 };
#define NX (1 + 7 + 3 * NTAU)

struct lp { double thr[NTAU], alt[NTAU], pw[NTAU]; int init; };

static void features(const struct nadi_inputs *in, struct lp *l, double dt, double x[NX])
{
    double alt = in->alt_m / 1000.0, thr = in->throttle, tas = in->tas_ms / 50.0, oat = in->oat_c / 20.0;
    double pw = thr * thr * (1.0 - 0.06 * alt);     /* rough power proxy: still no physics model */
    if (!l->init) {
        for (int k = 0; k < NTAU; k++) { l->thr[k] = thr; l->alt[k] = alt; l->pw[k] = pw; }
        l->init = 1;
    }
    for (int k = 0; k < NTAU; k++) {
        double a = dt / taus[k];
        l->thr[k] += a * (thr - l->thr[k]);
        l->alt[k] += a * (alt - l->alt[k]);
        l->pw[k] += a * (pw - l->pw[k]);
    }
    int i = 0;
    x[i++] = 1.0;
    x[i++] = thr; x[i++] = thr * thr; x[i++] = alt; x[i++] = alt * alt; x[i++] = tas; x[i++] = oat; x[i++] = thr * alt;
    for (int k = 0; k < NTAU; k++) { x[i++] = l->thr[k]; x[i++] = l->alt[k]; x[i++] = l->pw[k]; }
}

static double W[NADI_NCH][NX];

/* the neural network: standardised inputs -> tanh hidden layer -> outputs */
#define NH 64
static double xm[NX], xs[NX], W1[NH][NX], B1[NH], W2[NADI_NCH][NH], B2[NADI_NCH], ym[NADI_NCH], ys[NADI_NCH];

static int load_mlp(const char *path)
{
    FILE *f = fopen(path, "r");
    if (!f) return -1;
    int ok = 1;
#define RD(v) ok &= fscanf(f, "%lf", &(v)) == 1
    for (int i = 0; i < NX; i++) RD(xm[i]);
    for (int i = 0; i < NX; i++) RD(xs[i]);
    for (int h = 0; h < NH; h++) for (int i = 0; i < NX; i++) RD(W1[h][i]);
    for (int h = 0; h < NH; h++) RD(B1[h]);
    for (int c = 0; c < NADI_NCH; c++) for (int h = 0; h < NH; h++) RD(W2[c][h]);
    for (int c = 0; c < NADI_NCH; c++) RD(B2[c]);
    for (int c = 0; c < NADI_NCH; c++) RD(ym[c]);
    for (int c = 0; c < NADI_NCH; c++) RD(ys[c]);
#undef RD
    fclose(f);
    return ok ? 0 : -1;
}

static void predict_mlp(const double x[NX], double out[NADI_NCH])
{
    double z[NX], hdn[NH];
    for (int i = 0; i < NX; i++) z[i] = (x[i] - xm[i]) / xs[i];
    for (int h = 0; h < NH; h++) {
        double s = B1[h];
        for (int i = 0; i < NX; i++) s += W1[h][i] * z[i];
        hdn[h] = tanh(s);
    }
    for (int c = 0; c < NADI_NCH; c++) {
        double s = B2[c];
        for (int h = 0; h < NH; h++) s += W2[c][h] * hdn[h];
        out[c] = ym[c] + ys[c] * s;
    }
}

static void predict(const double x[NX], double out[NADI_NCH])
{
    for (int c = 0; c < NADI_NCH; c++) {
        double s = 0;
        for (int i = 0; i < NX; i++) s += W[c][i] * x[i];
        out[c] = s;
    }
}

/* raw-sensor features (no model at all): this engine's readings standardised
   by its own calibration window, as a direction, plus the direction of the
   change over the last 60 s */
struct raw { double sum[NADI_NCH], sum2[NADI_NCH]; int n; double hist[60][NADI_NCH]; int h, nh; };

static void raw_feed(struct raw *r, double t, const double m[NADI_NCH])
{
    if (t >= NADI_CAL_START_S && t < NADI_CAL_END_S) {
        for (int c = 0; c < NADI_NCH; c++) { r->sum[c] += m[c]; r->sum2[c] += m[c] * m[c]; }
        r->n++;
    }
    memcpy(r->hist[r->h], m, sizeof r->hist[0]);
    r->h = (r->h + 1) % 60;
    if (r->nh < 60) r->nh++;
}

static void raw_features(const struct raw *r, const double m[NADI_NCH], double f[NADI_FEAT])
{
    double n1 = 1e-6, n2 = 1e-6, a[NADI_NCH], b[NADI_NCH];
    const double *old = r->hist[r->nh < 60 ? 0 : r->h];
    for (int c = 0; c < NADI_NCH; c++) {
        double mu = r->sum[c] / (r->n ? r->n : 1);
        double sd = sqrt(fmax(r->sum2[c] / (r->n ? r->n : 1) - mu * mu, 1e-9)) + nadi_model_tolerance[c];
        a[c] = (m[c] - mu) / sd;
        b[c] = (m[c] - old[c]) / nadi_model_tolerance[c];
        n1 += a[c] * a[c]; n2 += b[c] * b[c];
    }
    n1 = sqrt(n1); n2 = sqrt(n2);
    for (int c = 0; c < NADI_NCH; c++) { f[c] = a[c] / n1; f[NADI_NCH + c] = b[c] / n2; }
}

/* detection bookkeeping per monitor: max score before the fault began (a
   false alarm at threshold m if >= m) and first time >= m after onset */
#define NM 6
static const double mult[NM] = { 1.0, 1.5, 2.0, 3.0, 5.0, 8.0 };
struct mon { double pre_max; double first[NM]; };

static void mon_init(struct mon *m) { m->pre_max = 0; for (int i = 0; i < NM; i++) m->first[i] = -1; }
static void mon_feed(struct mon *m, double t, double onset, double score, int calibrated)
{
    if (!calibrated) return;
    if (t < onset) { if (score > m->pre_max) m->pre_max = score; return; }
    for (int i = 0; i < NM; i++) if (m->first[i] < 0 && score >= mult[i]) m->first[i] = t;
}

static void write_feat(FILE *f, const char *set, uint64_t seed, int fault, const char *pipe, int dt, const double *x)
{
    fprintf(f, "%s,%llu,%d,%s,%d", set, (unsigned long long)seed, fault, pipe, dt);
    for (int i = 0; i < NADI_FEAT; i++) fprintf(f, ",%.5f", x[i]);
    fprintf(f, "\n");
}

int main(int argc, char **argv)
{
    const char *mode = "eval", *wfile = NULL, *mfile = NULL, *out = NULL, *runs = NULL, *set = "test";
    int n = 100; uint64_t s0 = 1;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "-m") && i + 1 < argc) mode = argv[++i];
        else if (!strcmp(argv[i], "-w") && i + 1 < argc) wfile = argv[++i];
        else if (!strcmp(argv[i], "-W") && i + 1 < argc) mfile = argv[++i];
        else if (!strcmp(argv[i], "-o") && i + 1 < argc) out = argv[++i];
        else if (!strcmp(argv[i], "-r") && i + 1 < argc) runs = argv[++i];
        else if (!strcmp(argv[i], "-n") && i + 1 < argc) n = atoi(argv[++i]);
        else if (!strcmp(argv[i], "-s") && i + 1 < argc) s0 = strtoull(argv[++i], 0, 10);
        else if (!strcmp(argv[i], "-t") && i + 1 < argc) set = argv[++i];
        else { fprintf(stderr, "usage: see the comment at the top of nadi_baseline.c\n"); return 2; }
    }
    int fit = !strcmp(mode, "fit");
    if (!fit) {
        FILE *wf = wfile ? fopen(wfile, "r") : NULL;
        if (!wf) { fprintf(stderr, "need -w ridge.txt\n"); return 2; }
        for (int c = 0; c < NADI_NCH; c++)
            for (int i = 0; i < NX; i++)
                if (fscanf(wf, "%lf", &W[c][i]) != 1) { fprintf(stderr, "bad weights file\n"); return 2; }
        fclose(wf);
        if (!mfile || load_mlp(mfile) != 0) { fprintf(stderr, "need -W mlp.txt\n"); return 2; }
    }
    FILE *fo = out ? fopen(out, fit ? "w" : "a") : stdout;
    FILE *fr = runs ? fopen(runs, "a") : NULL;
    if (fit) {
        fprintf(fo, "seed,t");
        for (int i = 0; i < NX; i++) fprintf(fo, ",x%d", i);
        for (int c = 0; c < NADI_NCH; c++) fprintf(fo, ",%s", nadi_ch_name[c]);
        fprintf(fo, "\n");
    }

    for (int r = 0; r < n; r++) {
        uint64_t seed = s0 + r;
        int fault = fit ? F_NONE : r % NADI_NFAULT;
        struct nadi_scenario sc;
        nadi_scenario_make(&sc, seed, fault);
        /* identical plant, noise and twin to nadi_eval */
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

        struct nadi_detector dt, dl, dm;
        nadi_det_init(&dt); nadi_det_init(&dl); nadi_det_init(&dm);
        struct lp lpf; memset(&lpf, 0, sizeof lpf);
        struct raw rw; memset(&rw, 0, sizeof rw);
        struct mon mt, ml, mm, mr; mon_init(&mt); mon_init(&ml); mon_init(&mm); mon_init(&mr);
        double onset = sc.fault == F_NONE ? 1e9 : sc.fault_onset_s;
        double acc_x[NX] = {0}; int nacc = 0;
        double alert_t = -1, alert_l = -1, alert_m = -1;

        long steps = (long)(sc.duration_s / NADI_DT);
        double meas[NADI_NCH], twin[NADI_NCH], learned[NADI_NCH], net[NADI_NCH], x[NX];
        for (long k = 0; k < steps; k++) {
            double t = k * NADI_DT;
            nadi_scenario_inputs(&sc, t, &in);
            double sev = nadi_scenario_severity(&sc, t);
            struct nadi_fault_effects fx;
            nadi_fault_effects(sc.fault, sev, &fx);
            nadi_step(&ps, &plant_p, &in, &fx);
            nadi_observe(&ps, &fx, meas);
            for (int c = 0; c < NADI_NCH; c++) meas[c] += nadi_noise_sigma[c] * nadi_rand_n(&rng);
            nadi_step(&ts, &twin_p, &in, NULL);
            nadi_observe(&ts, NULL, twin);
            features(&in, &lpf, NADI_DT, x);

            if (fit) {
                for (int i = 0; i < NX; i++) acc_x[i] += x[i];
                static double am[NADI_NCH]; if (nacc == 0) memset(am, 0, sizeof am);
                for (int c = 0; c < NADI_NCH; c++) am[c] += meas[c];
                if (++nacc == 100) {
                    if (t >= NADI_CAL_START_S) {
                        fprintf(fo, "%llu,%.0f", (unsigned long long)seed, t);
                        for (int i = 0; i < NX; i++) fprintf(fo, ",%.6f", acc_x[i] / 100);
                        for (int c = 0; c < NADI_NCH; c++) fprintf(fo, ",%.5f", am[c] / 100);
                        fprintf(fo, "\n");
                    }
                    memset(acc_x, 0, sizeof acc_x); nacc = 0;
                }
                continue;
            }

            predict(x, learned);
            predict_mlp(x, net);
            int ft = nadi_det_feed(&dt, t, in.oat_c, ts.turbo_sat, meas, twin);
            /* the learned model gets no physics hint (twin_unsure = 0) */
            nadi_det_feed(&dl, t, in.oat_c, 0, meas, learned);
            nadi_det_feed(&dm, t, in.oat_c, 0, meas, net);
            if (!ft) continue;
            raw_feed(&rw, t, dt.meas1);
            mon_feed(&mt, t, onset, dt.score, dt.calibrated);
            mon_feed(&ml, t, onset, dl.score, dl.calibrated);
            mon_feed(&mm, t, onset, dm.score, dm.calibrated);
            /* redline as a score: 1 when any channel is over its limit */
            mon_feed(&mr, t, onset, dt.redline_now ? 100.0 : 0.0, t >= NADI_CAL_END_S);

            /* classifier features, from each monitor's own alert to +120 s */
            if (sc.fault != F_NONE) {
                double f[NADI_FEAT];
                if (dt.level == LVL_ALERT && dt.alert_t >= onset && t <= dt.alert_t + 120.0) {
                    if (alert_t < 0) alert_t = t;
                    nadi_diag_features(&dt, f);
                    write_feat(fo, set, seed, sc.fault, "twin", (int)(t - alert_t), f);
                    raw_features(&rw, dt.meas1, f);
                    write_feat(fo, set, seed, sc.fault, "raw", (int)(t - alert_t), f);
                }
                if (dl.level == LVL_ALERT && dl.alert_t >= onset && t <= dl.alert_t + 120.0) {
                    if (alert_l < 0) alert_l = t;
                    nadi_diag_features(&dl, f);
                    write_feat(fo, set, seed, sc.fault, "learned", (int)(t - alert_l), f);
                }
                if (dm.level == LVL_ALERT && dm.alert_t >= onset && t <= dm.alert_t + 120.0) {
                    if (alert_m < 0) alert_m = t;
                    nadi_diag_features(&dm, f);
                    write_feat(fo, set, seed, sc.fault, "mlp", (int)(t - alert_m), f);
                }
            }
        }
        if (fr) {
            struct mon *m[4] = { &mt, &ml, &mm, &mr };
            const char *nm[4] = { "twin", "learned", "mlp", "redline" };
            for (int j = 0; j < 4; j++) {
                fprintf(fr, "%s,%llu,%s,%.0f,%s,%.3f", set, (unsigned long long)seed, nadi_fault_name[sc.fault],
                        sc.fault == F_NONE ? -1.0 : onset, nm[j], m[j]->pre_max);
                for (int i = 0; i < NM; i++) fprintf(fr, ",%.0f", m[j]->first[i]);
                fprintf(fr, "\n");
            }
        }
    }
    if (fo != stdout) fclose(fo);
    if (fr) fclose(fr);
    return 0;
}
