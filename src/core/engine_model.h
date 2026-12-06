/*
 * Nadi - mean-value model of a turbocharged 4-cylinder aero piston engine
 * (Rotax 914-class: 1211 cc, turbo with wastegate, liquid-cooled heads).
 *
 * The same code is used twice:
 *   - as the PLANT (the "real" engine, with unit-to-unit variation, sensor
 *     noise and injected faults), and
 *   - as the onboard TWIN (nominal parameters, no faults, no noise), which
 *     runs in lockstep on QNX and predicts what the sensors should read.
 *
 * All limits and numbers are illustrative and Rotax-914-like; they are not
 * taken from a certified engine manual.
 */
#ifndef NADI_ENGINE_MODEL_H
#define NADI_ENGINE_MODEL_H

#include <stdint.h>

#define NADI_DT 0.01          /* model step: 100 Hz */

/* Measured channels, in this order everywhere (frames, residuals, UI). */
enum nadi_ch {
    CH_RPM = 0,   /* engine rpm                       */
    CH_MAP,       /* manifold pressure, kPa           */
    CH_EGT,       /* exhaust gas temperature, degC    */
    CH_CHT,       /* cylinder head (coolant) temp, C  */
    CH_OILT,      /* oil temperature, degC            */
    CH_OILP,      /* oil pressure, kPa                */
    CH_FF,        /* fuel flow, L/h                   */
    CH_VIB,       /* vibration RMS, g                 */
    NADI_NCH
};

extern const char *const nadi_ch_name[NADI_NCH];
extern const char *const nadi_ch_unit[NADI_NCH];

/* Faults that can be injected into the plant. */
enum nadi_fault {
    F_NONE = 0,
    F_OIL_FILTER_CLOG,     /* oil starvation: the 2011 Predator loss     */
    F_TURBO_DEGRADATION,   /* worn turbo: cannot hold boost              */
    F_WASTEGATE_STUCK,     /* wastegate creeping shut: overboost         */
    F_INDUCTION_LEAK,      /* boost leak after the compressor            */
    F_IGNITION_MISFIRE,    /* one cylinder progressively misfiring       */
    F_COOLANT_LOSS,        /* loss of head cooling                       */
    F_EGT_SENSOR_DRIFT,    /* the SENSOR is wrong, the engine is fine    */
    NADI_NFAULT
};

extern const char *const nadi_fault_name[NADI_NFAULT];
extern const char *const nadi_fault_label[NADI_NFAULT];

/* Pilot / autopilot inputs. Known to both plant and twin. */
struct nadi_inputs {
    double throttle;   /* 0..1               */
    double alt_m;      /* pressure altitude  */
    double tas_ms;     /* true airspeed, m/s */
    double oat_c;      /* outside air temp   */
};

/* Physical parameters. The plant gets perturbed copies; the twin nominal. */
struct nadi_params {
    double vd;          /* displacement, m^3             */
    double eta_v;       /* volumetric efficiency         */
    double eta_th;      /* brake thermal efficiency      */
    double prop_c;      /* prop torque coefficient       */
    double inertia;     /* kg m^2                        */
    double turbo_gain;  /* available pressure ratio gain */
    double cool_h;      /* head cooling coefficient      */
    double oil_h;       /* oil cooler coefficient        */
    double oilp_gain;   /* oil pump pressure gain        */
    double egt_base;    /* EGT offset, C                 */
    int    unmodeled;   /* plant only: physics the twin does NOT contain
                           (prop efficiency vs airspeed, humidity on
                           power). Keeps the test honest.             */
    double humidity;    /* 0..1, plant only                              */
};

/* Internal state of the model. */
struct nadi_state {
    double omega;      /* rad/s           */
    double pr;         /* boost ratio     */
    double map;        /* kPa             */
    double egt;        /* C               */
    double cht;        /* C               */
    double oilt;       /* C               */
    double oilp;       /* kPa             */
    double ff;         /* L/h             */
    double vib;        /* g               */
    double power_kw;   /* shaft power, kW */
    int    turbo_sat;  /* 1 when the turbo cannot reach the boost target
                          (above critical altitude): the twin is less sure */
};

/* Fault knobs applied inside the plant step (all 0 = healthy). */
struct nadi_fault_effects {
    double filter_clog;   /* 0..1 */
    double turbo_loss;    /* 0..1 */
    double wg_stuck;      /* 0..1 */
    double leak;          /* 0..1 */
    double misfire;       /* 0..1 */
    double cool_loss;     /* 0..1 */
    double egt_drift_c;   /* sensor offset, C */
};

void nadi_params_nominal(struct nadi_params *p);
void nadi_params_perturb(struct nadi_params *p, uint64_t *rng, double frac);
void nadi_state_init(struct nadi_state *s, const struct nadi_inputs *in);
void nadi_fault_effects(enum nadi_fault f, double severity,
                        struct nadi_fault_effects *e);

/* Advance one NADI_DT step. fx may be NULL (healthy / twin). */
void nadi_step(struct nadi_state *s, const struct nadi_params *p,
               const struct nadi_inputs *in,
               const struct nadi_fault_effects *fx);

/* What an ideal sensor set would read (no noise). */
void nadi_observe(const struct nadi_state *s,
                  const struct nadi_fault_effects *fx, double out[NADI_NCH]);

/* Per-channel sensor noise (1 sigma). */
extern const double nadi_noise_sigma[NADI_NCH];

/* Small, fast, reproducible RNG (xorshift64*). */
double nadi_rand_u(uint64_t *rng);       /* [0,1)   */
double nadi_rand_n(uint64_t *rng);       /* N(0,1)  */

#endif
