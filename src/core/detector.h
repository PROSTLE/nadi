/*
 * Nadi - residual-based fault detector + the conventional redline baseline.
 *
 * Every 10 ms the twin predicts the 8 sensor channels. The detector:
 *   1. averages measured and predicted values to 1 Hz,
 *   2. during a calibration window (run-up, take-off, climb) fits a small
 *      affine correction per channel, measured ~ a + b * twin, which absorbs
 *      the unit-to-unit differences between this engine and the nominal twin,
 *      and measures the residual noise sigma,
 *   3. then runs a two-sided CUSUM on the standardised residual of every
 *      channel. A CUSUM crossing its threshold raises an ALERT.
 *
 * The baseline is what an engine monitor does today: alarm when a measured
 * value crosses a fixed limit (redline).
 */
#ifndef NADI_DETECTOR_H
#define NADI_DETECTOR_H

#include "engine_model.h"

#define NADI_CAL_START_S   20.0
#define NADI_CAL_END_S     420.0   /* run-up + take-off + climb   */
#define NADI_CAL_LATE_S    150.0   /* thermal fit window at the end */
#define NADI_CAL_LATE_MAX  160
#define NADI_CUSUM_K       1.0
#define NADI_CUSUM_H       14.0
#define NADI_EWMA_TAU_S    10.0
#define NADI_ADAPT_TAU_S   900.0

extern const double nadi_model_tolerance[NADI_NCH];

enum nadi_level { LVL_CALIBRATING = 0, LVL_NOMINAL, LVL_WATCH, LVL_ALERT };
extern const char *const nadi_level_name[4];

struct nadi_limits { double lo[NADI_NCH], hi[NADI_NCH]; };
extern const struct nadi_limits nadi_redlines;

struct nadi_detector {
    /* 1 Hz accumulation */
    int    nacc, nunsure;
    double acc_meas[NADI_NCH], acc_twin[NADI_NCH];
    double t_s;                       /* time of last 1 Hz tick */
    /* calibration sums for least squares per channel */
    int    ncal;
    double sx[NADI_NCH], sy[NADI_NCH], sxx[NADI_NCH], sxy[NADI_NCH], syy[NADI_NCH];
    int    nlate;
    double lxx[NADI_NCH], lxy[NADI_NCH];
    double late_m[NADI_CAL_LATE_MAX][NADI_NCH], late_w[NADI_CAL_LATE_MAX][NADI_NCH];
    double late_o[NADI_CAL_LATE_MAX];
    double ca[NADI_NCH], cb[NADI_NCH], sigma[NADI_NCH];
    int    calibrated;
    /* outputs at 1 Hz */
    double meas1[NADI_NCH], twin1[NADI_NCH], pred1[NADI_NCH];
    double z[NADI_NCH];               /* standardised residual          */
    double zf[NADI_NCH];              /* EWMA of z (feature for diag)   */
    double cpos[NADI_NCH], cneg[NADI_NCH];
    double score;                     /* max CUSUM / H                  */
    int    worst_ch;
    int    unsure_s;                  /* seconds spent in unsure regime */
    enum nadi_level level;
    double alert_t;                   /* first ALERT time, <0 if none   */
    int    alert_ch;
    /* baseline */
    double redline_t;                 /* first redline time, <0 if none */
    int    redline_ch;
    int    redline_now;               /* bitmask of channels over limit */
};

void nadi_det_init(struct nadi_detector *d);

/* Feed one 100 Hz sample. Returns 1 when a new 1 Hz result is ready. */
/* twin_unsure: 1 when the twin is in a regime the calibration window could
 * not teach it (turbo saturated above critical altitude). Boost-dependent
 * channels then get a wider tolerance instead of false alarms. */
int nadi_det_feed(struct nadi_detector *d, double t_s, double oat_c, int twin_unsure,
                  const double meas[NADI_NCH], const double twin[NADI_NCH]);

#endif
