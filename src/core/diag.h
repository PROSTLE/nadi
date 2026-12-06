/*
 * Nadi - diagnosis: which fault is it, and how long until a limit?
 *
 *  - A small softmax classifier, trained offline on simulated missions
 *    (tools/train_classifier.py -> core/diag_weights.h), reads the
 *    direction of the residual vector and names the fault. Residual
 *    patterns differ per fault: a clogging oil filter pulls oil pressure
 *    down and oil temperature up, a sensor drift moves one channel alone.
 *  - A time-to-limit estimate fits a line to the last 60 s of every
 *    limited channel and extrapolates to its redline.
 *
 * On QNX this runs in its own process (nadi_diag) under a sporadic-server
 * CPU budget, so it can never starve the twin.
 */
#ifndef NADI_DIAG_H
#define NADI_DIAG_H

#include "detector.h"

#define NADI_FEAT 16
#define NADI_TTL_WIN 60

struct nadi_diag {
    int    cls;                      /* enum nadi_fault, F_NONE if unsure */
    double prob[NADI_NFAULT];
    double confidence;
    /* time to limit */
    double hist[NADI_TTL_WIN][NADI_NCH];
    int    nh, head;
    double ttl_s;                    /* <0 if no channel is heading to a limit */
    int    ttl_ch;
};

void nadi_diag_init(struct nadi_diag *g);
void nadi_diag_features(const struct nadi_detector *d, double f[NADI_FEAT]);
/* Call once per 1 Hz detector result. */
void nadi_diag_update(struct nadi_diag *g, const struct nadi_detector *d);
/* Time-to-limit only (cheap; may be called every tick). */
void nadi_diag_ttl(struct nadi_diag *g, const struct nadi_detector *d);

#endif
