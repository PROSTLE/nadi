/* Nadi - flight profiles and fault schedules (reproducible from a seed). */
#ifndef NADI_SCENARIO_H
#define NADI_SCENARIO_H

#include "engine_model.h"

#define NADI_MAX_LEGS 32

struct nadi_leg { double t0, throttle, alt_m, tas_ms; };

struct nadi_scenario {
    uint64_t seed;
    double   duration_s;
    double   oat_offset_c;
    int      nlegs;
    struct nadi_leg legs[NADI_MAX_LEGS];
    /* fault */
    enum nadi_fault fault;
    double   fault_onset_s;
    double   fault_ramp_s;    /* time from onset to full severity */
};

/* Random mission: run-up, take-off, climb, cruise legs. fault may be
 * F_NONE. If fault < 0, a random fault (or none) is chosen. */
void nadi_scenario_make(struct nadi_scenario *sc, uint64_t seed, int fault);

/* A fixed, good-looking mission for the live demo. */
void nadi_scenario_demo(struct nadi_scenario *sc);

/* Inputs at time t (smoothly interpolated between legs). */
void nadi_scenario_inputs(const struct nadi_scenario *sc, double t,
                          struct nadi_inputs *in);

/* Fault severity 0..1 at time t. */
double nadi_scenario_severity(const struct nadi_scenario *sc, double t);

#endif
