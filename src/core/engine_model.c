/* Nadi - mean-value turbocharged aero piston engine model. See header. */
#include "engine_model.h"
#include <math.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

const char *const nadi_ch_name[NADI_NCH] = {
    "rpm", "map", "egt", "cht", "oilt", "oilp", "ff", "vib"
};
const char *const nadi_ch_unit[NADI_NCH] = {
    "rpm", "kPa", "C", "C", "C", "kPa", "L/h", "g"
};
const char *const nadi_fault_name[NADI_NFAULT] = {
    "none", "oil_filter_clog", "turbo_degradation", "wastegate_stuck",
    "induction_leak", "ignition_misfire", "coolant_loss", "egt_sensor_drift"
};
const char *const nadi_fault_label[NADI_NFAULT] = {
    "No fault", "Oil filter clogging", "Turbocharger degradation",
    "Wastegate sticking shut", "Induction (boost) leak",
    "Ignition misfire", "Coolant loss", "EGT sensor drift (engine OK)"
};

const double nadi_noise_sigma[NADI_NCH] = {
    12.0,  /* rpm  */
    0.6,   /* map  */
    5.0,   /* egt  */
    0.6,   /* cht  */
    0.5,   /* oilt */
    5.0,   /* oilp */
    0.25,  /* ff   */
    0.06   /* vib  */
};

/* ---------------------------------------------------------------- RNG -- */
static uint64_t xs(uint64_t *r)
{
    uint64_t x = *r ? *r : 0x9E3779B97F4A7C15ULL;
    x ^= x >> 12; x ^= x << 25; x ^= x >> 27;
    *r = x;
    return x * 0x2545F4914F6CDD1DULL;
}
double nadi_rand_u(uint64_t *rng) { return (xs(rng) >> 11) * (1.0 / 9007199254740992.0); }
double nadi_rand_n(uint64_t *rng)
{
    double u1 = nadi_rand_u(rng), u2 = nadi_rand_u(rng);
    if (u1 < 1e-300) u1 = 1e-300;
    return sqrt(-2.0 * log(u1)) * cos(2.0 * M_PI * u2);
}

/* ------------------------------------------------------------- params -- */
void nadi_params_nominal(struct nadi_params *p)
{
    p->vd         = 1.211e-3;
    p->eta_v      = 0.95;
    p->eta_th     = 0.36;
    p->prop_c     = 2.76e-4;
    p->inertia    = 0.6;
    p->turbo_gain = 1.0;
    p->cool_h     = 0.1457;
    p->oil_h      = 0.0433;
    p->oilp_gain  = 420.0;
    p->egt_base   = 560.0;
    p->unmodeled  = 0;
    p->humidity   = 0.0;
}

void nadi_params_perturb(struct nadi_params *p, uint64_t *rng, double frac)
{
    double *f[] = { &p->eta_v, &p->eta_th, &p->prop_c, &p->turbo_gain,
                    &p->cool_h, &p->oil_h, &p->oilp_gain };
    for (unsigned i = 0; i < sizeof f / sizeof f[0]; i++)
        *f[i] *= 1.0 + frac * (2.0 * nadi_rand_u(rng) - 1.0);
    p->egt_base += 15.0 * (2.0 * nadi_rand_u(rng) - 1.0);
    p->unmodeled = 1;
    p->humidity  = nadi_rand_u(rng);
}

void nadi_fault_effects(enum nadi_fault f, double s, struct nadi_fault_effects *e)
{
    e->filter_clog = e->turbo_loss = e->wg_stuck = e->leak = 0.0;
    e->misfire = e->cool_loss = e->egt_drift_c = 0.0;
    if (s < 0.0) s = 0.0;
    if (s > 1.0) s = 1.0;
    switch (f) {
    case F_OIL_FILTER_CLOG:   e->filter_clog = s; break;
    case F_TURBO_DEGRADATION: e->turbo_loss  = s; break;
    case F_WASTEGATE_STUCK:   e->wg_stuck    = s; break;
    case F_INDUCTION_LEAK:    e->leak        = s; break;
    case F_IGNITION_MISFIRE:  e->misfire     = s; break;
    case F_COOLANT_LOSS:      e->cool_loss   = s; break;
    case F_EGT_SENSOR_DRIFT:  e->egt_drift_c = 140.0 * s; break;
    default: break;
    }
}

/* ------------------------------------------------------------ physics -- */
static double p_amb_kpa(double alt_m)
{
    double h = alt_m < 0 ? 0 : alt_m;
    return 101.325 * pow(1.0 - 2.25577e-5 * h, 5.25588);
}

static double lag(double x, double target, double tau)
{
    return x + (target - x) * (NADI_DT / tau);
}

void nadi_state_init(struct nadi_state *s, const struct nadi_inputs *in)
{
    s->omega = 2500.0 * 2.0 * M_PI / 60.0;
    s->pr = 1.0;
    s->map = 28.0 + 87.0 * in->throttle;
    s->egt = 650.0;
    s->cht = 70.0;
    s->oilt = 80.0;
    s->oilp = 350.0;
    s->ff = 10.0;
    s->vib = 0.6;
    s->power_kw = 10.0;
    s->turbo_sat = 0;
}

void nadi_step(struct nadi_state *s, const struct nadi_params *p,
               const struct nadi_inputs *in, const struct nadi_fault_effects *fx)
{
    static const struct nadi_fault_effects none = {0};
    if (!fx) fx = &none;

    double t      = in->throttle < 0 ? 0 : (in->throttle > 1 ? 1 : in->throttle);
    double pamb   = p_amb_kpa(in->alt_m);
    double tamb_k = in->oat_c + 273.15;
    double rho    = pamb * 1000.0 / (287.0 * tamb_k);
    double rpm    = s->omega * 60.0 / (2.0 * M_PI);

    /* --- turbo + wastegate controller --------------------------------- */
    double map_target = 28.0 + 87.0 * t;
    double pr_req     = map_target / (pamb * 0.97);
    double exh        = pow(fmax(rpm, 500.0) / 5500.0, 1.3) * (0.3 + 0.7 * t);
    double pr_avail   = 1.0 + p->turbo_gain * exh * (1.0 - 0.55 * fx->turbo_loss);
    double leakf      = 1.0 - 0.25 * fx->leak;
    double pr_cmd;
    if (pr_req >= 1.0) pr_cmd = pr_req / leakf;   /* controller compensates leak */
    else               pr_cmd = 1.0;
    s->turbo_sat = pr_cmd > pr_avail - 0.02;
    if (pr_cmd > pr_avail) pr_cmd = pr_avail;
    if (pr_cmd < 1.0) pr_cmd = 1.0;
    pr_cmd += fx->wg_stuck * 0.5 * (pr_avail - pr_cmd) + fx->wg_stuck * 0.25;
    s->pr = lag(s->pr, pr_cmd, 1.2);

    double map_ss = (pr_req >= 1.0) ? pamb * 0.97 * s->pr : map_target * s->pr;
    map_ss *= leakf;
    s->map = lag(s->map, map_ss, 0.3);

    /* --- air, fuel, power -------------------------------------------- */
    double t_int  = tamb_k * (1.0 + (pow(s->pr, 0.2857) - 1.0) / 0.70);
    double rho_i  = s->map * 1000.0 / (287.0 * t_int);
    double mdot   = p->eta_v * rho_i * p->vd * s->omega / (4.0 * M_PI);
    double afr    = (12.6 + 1.8 * (1.0 - t)) * (1.0 + 0.10 * fx->leak);
    double mfuel  = mdot / afr;
    double fire   = 1.0 - 0.25 * fx->misfire;
    double p_w    = p->eta_th * 43e6 * mdot / fmax(afr, 14.7) * fire;
    if (p->unmodeled) p_w *= 1.0 - 0.025 * p->humidity;      /* water vapour */
    s->power_kw   = p_w / 1000.0;
    s->ff         = lag(s->ff, mfuel * 3600.0 / 0.72, 0.5);

    double q_eng  = p_w / fmax(s->omega, 50.0) - (6.0 + 0.012 * s->omega);
    /* governed prop: load falls only weakly with air density */
    double q_prop = p->prop_c * 1.225 * pow(rho / 1.225, 0.12) * s->omega * s->omega;
    if (p->unmodeled) q_prop *= 1.0 - 0.03 * (in->tas_ms / 50.0);   /* prop efficiency */
    s->omega     += (q_eng - q_prop) / p->inertia * NADI_DT;
    if (s->omega < 120.0) s->omega = 120.0;

    /* --- temperatures ------------------------------------------------- */
    double load   = s->power_kw / 72.0;
    double egt_ss = p->egt_base + 300.0 * load + 22.0 * (afr - 12.6)
                  + 70.0 * (s->pr - 1.0) + 70.0 * fx->turbo_loss
                  - 80.0 * fx->misfire;
    s->egt = lag(s->egt, egt_ss, 4.0);

    double pk     = pow(fmax(s->power_kw, 0.5), 0.7);
    double cool   = p->cool_h * (1.0 - 0.6 * fx->cool_loss) * (1.0 + in->tas_ms / 80.0);
    double dcht   = (pk * (1.0 + 0.4 * (s->pr - 1.0)) - cool * (s->cht - in->oat_c)) / 26.0;
    s->cht       += dcht * NADI_DT;

    double ph     = pow(fmax(s->power_kw, 0.5), 0.4);
    double oil_cool = p->oil_h * (1.0 + in->tas_ms / 200.0);
    if (s->oilt < 88.0)                                 /* oil thermostat */
        oil_cool *= 0.85 + 0.15 * fmax(0.0, (s->oilt - 78.0) / 10.0);
    double doil   = (ph + 0.03 * (s->cht - s->oilt) + 1.5 * fx->filter_clog
                     - oil_cool * (s->oilt - in->oat_c)) / 16.0;
    s->oilt      += doil * NADI_DT;

    double rpmf   = rpm / 4500.0; if (rpmf > 1.0) rpmf = 1.0;
    double oilp_ss = p->oilp_gain * (0.35 + 0.65 * rpmf)
                   * (1.0 - 0.004 * (s->oilt - 90.0))
                   * (1.0 - 0.8 * fx->filter_clog);
    s->oilp = lag(s->oilp, oilp_ss, 1.0);

    double vib_ss = 0.6 + 0.25 * (rpm / 5500.0) * (rpm / 5500.0)
                  + 1.8 * fx->misfire + 0.9 * fx->turbo_loss;
    s->vib = lag(s->vib, vib_ss, 0.5);
}

void nadi_observe(const struct nadi_state *s, const struct nadi_fault_effects *fx,
                  double out[NADI_NCH])
{
    out[CH_RPM]  = s->omega * 60.0 / (2.0 * M_PI);
    out[CH_MAP]  = s->map;
    out[CH_EGT]  = s->egt + (fx ? fx->egt_drift_c : 0.0);
    out[CH_CHT]  = s->cht;
    out[CH_OILT] = s->oilt;
    out[CH_OILP] = s->oilp;
    out[CH_FF]   = s->ff;
    out[CH_VIB]  = s->vib;
}
