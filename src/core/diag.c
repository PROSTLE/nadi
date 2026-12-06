#include "diag.h"
#include "diag_weights.h"
#include <math.h>
#include <string.h>

void nadi_diag_init(struct nadi_diag *g)
{
    memset(g, 0, sizeof *g);
    g->cls = F_NONE;
    g->ttl_s = -1.0;
    g->ttl_ch = -1;
}

void nadi_diag_features(const struct nadi_detector *d, double f[NADI_FEAT])
{
    double n1 = 1e-6, n2 = 1e-6, u[NADI_NCH];
    for (int c = 0; c < NADI_NCH; c++) {
        n1 += d->zf[c] * d->zf[c];
        u[c] = d->cpos[c] - d->cneg[c];
        n2 += u[c] * u[c];
    }
    n1 = sqrt(n1); n2 = sqrt(n2);
    for (int c = 0; c < NADI_NCH; c++) {
        f[c] = d->zf[c] / n1;
        f[NADI_NCH + c] = u[c] / n2;
    }
}

static void classify(struct nadi_diag *g, const struct nadi_detector *d)
{
    double f[NADI_FEAT], logit[NADI_NFAULT], mx = -1e300, sum = 0.0;
    nadi_diag_features(d, f);
    for (int k = 0; k < NADI_NFAULT; k++) {
        double s = nadi_cls_b[k];
        for (int i = 0; i < NADI_FEAT; i++) s += nadi_cls_w[k][i] * f[i];
        logit[k] = s;
        if (s > mx) mx = s;
    }
    for (int k = 0; k < NADI_NFAULT; k++) { g->prob[k] = exp(logit[k] - mx); sum += g->prob[k]; }
    int best = 0;
    for (int k = 0; k < NADI_NFAULT; k++) {
        g->prob[k] /= sum;
        if (g->prob[k] > g->prob[best]) best = k;
    }
    g->cls = NADI_CLS_TRAINED ? best : F_NONE;
    g->confidence = g->prob[best];
}

void nadi_diag_ttl(struct nadi_diag *g, const struct nadi_detector *d)
{
    memcpy(g->hist[g->head], d->meas1, sizeof g->hist[0]);
    g->head = (g->head + 1) % NADI_TTL_WIN;
    if (g->nh < NADI_TTL_WIN) g->nh++;
    g->ttl_s = -1.0;
    g->ttl_ch = -1;
    if (g->nh < 30) return;

    for (int c = 0; c < NADI_NCH; c++) {
        double lo = nadi_redlines.lo[c], hi = nadi_redlines.hi[c];
        if (lo < -1e8 && hi > 1e8) continue;
        /* least-squares slope over the window */
        double sx = 0, sy = 0, sxx = 0, sxy = 0; int n = g->nh;
        for (int i = 0; i < n; i++) {
            int idx = (g->head - n + i + NADI_TTL_WIN) % NADI_TTL_WIN;
            double x = i, y = g->hist[idx][c];
            sx += x; sy += y; sxx += x * x; sxy += x * y;
        }
        double slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
        double now = sy / n + slope * ((n - 1) - sx / n);   /* fitted value at end */
        double ttl = -1.0;
        if (hi < 1e8 && slope > 1e-9 && now < hi) ttl = (hi - now) / slope;
        if (lo > -1e8 && slope < -1e-9 && now > lo) ttl = (lo - now) / slope;
        /* only meaningful trends: ignore anything beyond 30 minutes */
        if (ttl > 0 && ttl < 1800.0 && (g->ttl_s < 0 || ttl < g->ttl_s)) {
            g->ttl_s = ttl;
            g->ttl_ch = c;
        }
    }
}

void nadi_diag_update(struct nadi_diag *g, const struct nadi_detector *d)
{
    nadi_diag_ttl(g, d);
    if (d->level == LVL_ALERT || d->level == LVL_WATCH) classify(g, d);
    else { g->cls = F_NONE; g->confidence = 0.0; }
}
