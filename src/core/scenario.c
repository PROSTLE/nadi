#include "scenario.h"
#include <math.h>
#include <string.h>

static void add_leg(struct nadi_scenario *sc, double t0, double thr,
                    double alt, double tas)
{
    if (sc->nlegs >= NADI_MAX_LEGS) return;
    struct nadi_leg *l = &sc->legs[sc->nlegs++];
    l->t0 = t0; l->throttle = thr; l->alt_m = alt; l->tas_ms = tas;
}

void nadi_scenario_make(struct nadi_scenario *sc, uint64_t seed, int fault)
{
    uint64_t r = seed * 0x9E3779B97F4A7C15ULL + 12345;
    memset(sc, 0, sizeof *sc);
    sc->seed = seed;
    sc->duration_s = 1800.0;
    sc->oat_offset_c = 16.0 * nadi_rand_u(&r) - 8.0;

    double cruise_alt = 2000.0 + 3000.0 * nadi_rand_u(&r);
    add_leg(sc, 0.0,   0.30, 0.0, 0.0);           /* run-up        */
    add_leg(sc, 40.0,  1.00, 0.0, 30.0);          /* take-off roll */
    add_leg(sc, 100.0, 0.85, 400.0, 35.0);        /* climb         */
    double climb_s = cruise_alt / 4.0;
    double t = 100.0 + climb_s;
    add_leg(sc, t, 0.85, cruise_alt, 35.0);
    double alt = cruise_alt;
    while (t < sc->duration_s && sc->nlegs < NADI_MAX_LEGS - 1) {
        t += 60.0 + 150.0 * nadi_rand_u(&r);
        if (nadi_rand_u(&r) < 0.25) {
            alt += 1200.0 * (nadi_rand_u(&r) - 0.5);
            if (alt < 1200.0) alt = 1200.0;
            if (alt > 5500.0) alt = 5500.0;
        }
        add_leg(sc, t, 0.55 + 0.25 * nadi_rand_u(&r), alt,
                42.0 + 14.0 * nadi_rand_u(&r));
    }

    if (fault < 0) {
        int k = (int)(nadi_rand_u(&r) * NADI_NFAULT);   /* 0 = none */
        if (k >= NADI_NFAULT) k = NADI_NFAULT - 1;
        fault = k;
    }
    sc->fault = (enum nadi_fault)fault;
    sc->fault_onset_s = 480.0 + 600.0 * nadi_rand_u(&r);
    sc->fault_ramp_s  = 180.0 + 540.0 * nadi_rand_u(&r);
}

void nadi_scenario_demo(struct nadi_scenario *sc)
{
    memset(sc, 0, sizeof *sc);
    sc->seed = 7;
    sc->duration_s = 1e9;          /* runs until stopped */
    sc->oat_offset_c = 2.0;
    add_leg(sc, 0.0,   0.30, 0.0, 0.0);
    add_leg(sc, 30.0,  1.00, 0.0, 30.0);
    add_leg(sc, 80.0,  0.85, 300.0, 35.0);
    add_leg(sc, 200.0, 0.85, 800.0, 35.0);
    add_leg(sc, 240.0, 0.68, 900.0, 48.0);
    add_leg(sc, 1e8,   0.68, 900.0, 48.0);
    sc->fault = F_NONE;
}

void nadi_scenario_inputs(const struct nadi_scenario *sc, double t,
                          struct nadi_inputs *in)
{
    int i = 0;
    while (i + 1 < sc->nlegs && sc->legs[i + 1].t0 <= t) i++;
    const struct nadi_leg *a = &sc->legs[i];
    const struct nadi_leg *b = (i + 1 < sc->nlegs) ? &sc->legs[i + 1] : a;

    /* throttle and speed change over ~8 s; altitude ramps linearly. */
    double thr = a->throttle, tas = a->tas_ms;
    if (i > 0) {
        const struct nadi_leg *p = &sc->legs[i - 1];
        double k = (t - a->t0) / 8.0;
        if (k < 1.0) {
            thr = p->throttle + (a->throttle - p->throttle) * k;
            tas = p->tas_ms + (a->tas_ms - p->tas_ms) * k;
        }
    }
    double alt = a->alt_m;
    if (b != a && b->t0 > a->t0) {
        double k = (t - a->t0) / (b->t0 - a->t0);
        if (k > 1.0) k = 1.0;
        alt = a->alt_m + (b->alt_m - a->alt_m) * k;
    }
    in->throttle = thr;
    in->tas_ms = tas;
    in->alt_m = alt;
    in->oat_c = 15.0 - 6.5 * alt / 1000.0 + sc->oat_offset_c;
}

double nadi_scenario_severity(const struct nadi_scenario *sc, double t)
{
    if (sc->fault == F_NONE || t < sc->fault_onset_s) return 0.0;
    double k = (t - sc->fault_onset_s) / sc->fault_ramp_s;
    if (k > 1.0) k = 1.0;
    return pow(k, 1.3);     /* faults start slowly, then accelerate */
}
