#include "detector.h"
#include <math.h>
#include <string.h>

/* 1-sigma model tolerance at 1 Hz, per channel (engineering judgement,
 * checked against healthy missions in nadi_eval). */
const double nadi_model_tolerance[NADI_NCH] = {
    /* rpm  map  egt  cht  oilt  oilp  ff    vib  */
    40.0, 1.8, 8.0, 2.0, 1.5,  8.0, 0.4, 0.05
};

const char *const nadi_level_name[4] = { "CALIBRATING", "NOMINAL", "WATCH", "ALERT" };

/* Illustrative, Rotax-914-like limits. NaN-free: use +-1e9 for "none". */
const struct nadi_limits nadi_redlines = {
    /*            rpm    map    egt    cht    oilt   oilp   ff    vib   */
    .lo = {   -1e9,  -1e9,  -1e9,  -1e9,  -1e9,  150.0, -1e9, -1e9 },
    .hi = { 5800.0, 120.0, 950.0, 120.0, 130.0,   1e9,  1e9,  2.5 },
};

void nadi_det_init(struct nadi_detector *d)
{
    memset(d, 0, sizeof *d);
    d->alert_t = -1.0;
    d->alert_ch = -1;
    d->redline_t = -1.0;
    d->redline_ch = -1;
    d->worst_ch = -1;
    d->level = LVL_CALIBRATING;
    for (int c = 0; c < NADI_NCH; c++) { d->cb[c] = 1.0; d->sigma[c] = 1.0; }
}

static int is_thermal(int c) { return c == CH_EGT || c == CH_CHT || c == CH_OILT; }

static void finish_calibration(struct nadi_detector *d)
{
    for (int c = 0; c < NADI_NCH; c++) {
        if (is_thermal(c)) {
            /* slow thermal states: a gain fitted on a warm-up transient
             * extrapolates badly, so use an offset measured over the end
             * of the window, when the engine is closest to steady. */
            /* heat-transfer mismatch scales the temperature rise above
             * ambient: measured - oat = b * (twin - oat).               */
            double b = d->lxy[c] / (d->lxx[c] > 1e-9 ? d->lxx[c] : 1e-9);
            if (b < 0.8) b = 0.8;
            if (b > 1.25) b = 1.25;
            double n = d->nlate, se = 0.0, se2 = 0.0;
            for (int i = 0; i < d->nlate; i++) {
                double e = d->late_m[i][c] - (d->late_o[i] + b * (d->late_w[i][c] - d->late_o[i]));
                se += e; se2 += e * e;
            }
            double mu = se / n, var = se2 / n - mu * mu;
            double tol = nadi_model_tolerance[c];
            d->ca[c] = mu; d->cb[c] = b;
            d->sigma[c] = sqrt((var > 0 ? var : 0) + tol * tol);
            continue;
        }
        double n = d->ncal;
        double vx = d->sxx[c] - d->sx[c] * d->sx[c] / n;
        double cxy = d->sxy[c] - d->sx[c] * d->sy[c] / n;
        double b = (vx > 1e-9) ? cxy / vx : 1.0;
        /* keep the correction physically small */
        if (b < 0.8) b = 0.8;
        if (b > 1.2) b = 1.2;
        double a = (d->sy[c] - b * d->sx[c]) / n;
        /* residual variance of the fit */
        double ss = d->syy[c] - 2 * a * d->sy[c] - 2 * b * d->sxy[c]
                  + n * a * a + 2 * a * b * d->sx[c] + b * b * d->sxx[c];
        double var = ss / (n > 3 ? n - 2 : 1);
        /* model tolerance: how well a nominal twin can ever match a real
         * engine in conditions the calibration window did not cover */
        double tol = nadi_model_tolerance[c];
        double sg = sqrt((var > 0 ? var : 0) + tol * tol);
        d->ca[c] = a; d->cb[c] = b; d->sigma[c] = sg;
    }
    d->calibrated = 1;
}

int nadi_det_feed(struct nadi_detector *d, double t_s, double oat_c, int twin_unsure,
                  const double meas[NADI_NCH], const double twin[NADI_NCH])
{
    if (twin_unsure) d->nunsure++;
    for (int c = 0; c < NADI_NCH; c++) {
        d->acc_meas[c] += meas[c];
        d->acc_twin[c] += twin[c];
    }
    if (++d->nacc < 100) return 0;

    double m[NADI_NCH], w[NADI_NCH];
    for (int c = 0; c < NADI_NCH; c++) {
        m[c] = d->acc_meas[c] / d->nacc;
        w[c] = d->acc_twin[c] / d->nacc;
        d->acc_meas[c] = d->acc_twin[c] = 0.0;
        d->meas1[c] = m[c];
        d->twin1[c] = w[c];
    }
    int unsure = d->nunsure > 0;
    d->nunsure = 0;
    d->nacc = 0;
    d->t_s = t_s;
    if (unsure) d->unsure_s++;

    /* ---- baseline: fixed redlines ------------------------------------ */
    d->redline_now = 0;
    for (int c = 0; c < NADI_NCH; c++) {
        int over = m[c] > nadi_redlines.hi[c] || m[c] < nadi_redlines.lo[c];
        if (c == CH_OILP && m[CH_RPM] < 3500.0) over = 0;   /* low-rpm exemption */
        if (over) {
            d->redline_now |= 1 << c;
            if (d->redline_t < 0) { d->redline_t = t_s; d->redline_ch = c; }
        }
    }

    /* ---- calibration ------------------------------------------------- */
    if (!d->calibrated) {
        if (t_s >= NADI_CAL_START_S) {
            for (int c = 0; c < NADI_NCH; c++) {
                d->sx[c] += w[c]; d->sy[c] += m[c];
                d->sxx[c] += w[c] * w[c]; d->sxy[c] += w[c] * m[c];
                d->syy[c] += m[c] * m[c];
            }
            d->ncal++;
            if (t_s >= NADI_CAL_END_S - NADI_CAL_LATE_S && d->nlate < NADI_CAL_LATE_MAX) {
                for (int c = 0; c < NADI_NCH; c++) {
                    double x = w[c] - oat_c, y = m[c] - oat_c;
                    d->lxx[c] += x * x; d->lxy[c] += x * y;
                    d->late_m[d->nlate][c] = m[c];
                    d->late_w[d->nlate][c] = w[c];
                }
                d->late_o[d->nlate] = oat_c;
                d->nlate++;
            }
        }
        for (int c = 0; c < NADI_NCH; c++) d->pred1[c] = w[c];
        if (t_s >= NADI_CAL_END_S && d->ncal > 30) finish_calibration(d);
        d->level = LVL_CALIBRATING;
        return 1;
    }

    /* ---- CUSUM on standardised residuals ------------------------------ */
    double best = 0.0; int bc = -1;
    double a = 1.0 / NADI_EWMA_TAU_S;
    for (int c = 0; c < NADI_NCH; c++) {
        if (is_thermal(c))
            d->pred1[c] = d->ca[c] + oat_c + d->cb[c] * (w[c] - oat_c);
        else
            d->pred1[c] = d->ca[c] + d->cb[c] * w[c];
        double sg = d->sigma[c];
        if (unsure && (c == CH_MAP || c == CH_RPM || c == CH_FF || c == CH_EGT))
            sg *= 2.5;
        else if (unsure && c == CH_CHT)
            sg *= 1.6;
        double z = (m[c] - d->pred1[c]) / sg;
        /* guarded adaptation: while everything looks healthy, let the
         * offset follow this engine very slowly (tau 15 min). Frozen as
         * soon as any channel starts to look suspicious. */
        if (d->level == LVL_NOMINAL && d->score < 0.25 && fabs(z) < 2.0)
            d->ca[c] += (m[c] - d->pred1[c]) / NADI_ADAPT_TAU_S;
        d->z[c] = z;
        d->zf[c] += a * (z - d->zf[c]);
        d->cpos[c] = fmax(0.0, d->cpos[c] + z - NADI_CUSUM_K);
        d->cneg[c] = fmax(0.0, d->cneg[c] - z - NADI_CUSUM_K);
        double s = fmax(d->cpos[c], d->cneg[c]);
        if (s > best) { best = s; bc = c; }
    }
    d->score = best / NADI_CUSUM_H;
    d->worst_ch = bc;
    if (d->level != LVL_ALERT) {         /* ALERT latches until reset */
        if (d->score >= 1.0) {
            d->level = LVL_ALERT;
            d->alert_t = t_s;
            d->alert_ch = bc;
        } else if (d->score >= 0.5) d->level = LVL_WATCH;
        else d->level = LVL_NOMINAL;
    }
    return 1;
}
