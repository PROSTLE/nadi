/*
 * nadi_engine - the engine on the test bench.
 *
 * Stands in for the real engine + its ECU's sensor bus. It runs the PLANT
 * model (a specific engine with its own small manufacturing differences,
 * unmodelled physics and noisy sensors) at 100 Hz and publishes one sensor
 * frame per tick. On real hardware this process is replaced by a CAN
 * driver reading the engine ECU (e.g. a CANaerospace engine bus); nothing
 * downstream changes.
 *
 * Faults are injected through /dev/nadi/fault on QNX:
 *     echo "oil_filter_clog 120" > /dev/nadi/fault     # 120 s to full severity
 *     echo clear > /dev/nadi/fault
 * or through nadi_ctl / the dashboard on any OS.
 *
 *   nadi_engine [-s seed] [-w warp] [-W warp_until_s]
 *     -w 8 -W 430  runs 8x faster than real time until t = 430 s, so the
 *                  twin's learning phase (run-up, take-off, climb) takes
 *                  about a minute in a demo.
 */
#define _GNU_SOURCE
#include "../core/engine_model.h"
#include "../core/scenario.h"
#include "nadi_shm.h"
#include "rt.h"
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>

static struct nadi_shm *g_shm;
static volatile int g_fault = F_NONE;
static volatile double g_onset = -1, g_ramp = 120;
static volatile double g_t;
static volatile int g_pending_fault = -2;      /* from /dev/nadi/fault */
static volatile double g_pending_ramp = 120;

static int parse_fault(const char *s)
{
    for (int k = 0; k < NADI_NFAULT; k++)
        if (!strncmp(s, nadi_fault_name[k], strlen(nadi_fault_name[k]))) return k;
    if (!strncmp(s, "clear", 5)) return F_NONE;
    return -1;
}

static int dev_fault_read(char *buf, size_t cap)
{
    return snprintf(buf, cap, "fault=%s onset_t=%.1f ramp_s=%.0f t=%.1f\n"
                    "faults: clear oil_filter_clog turbo_degradation wastegate_stuck "
                    "induction_leak ignition_misfire coolant_loss egt_sensor_drift\n",
                    nadi_fault_name[g_fault], g_onset, g_ramp, g_t);
}

static void dev_fault_write(const char *buf, size_t len)
{
    (void)len;
    int f = parse_fault(buf);
    if (f < 0) return;
    double ramp = 120;
    const char *sp = strchr(buf, ' ');
    if (sp) { double r = atof(sp + 1); if (r >= 5) ramp = r; }
    g_pending_ramp = ramp;
    __atomic_store_n(&g_pending_fault, f, __ATOMIC_RELEASE);
}

static volatile sig_atomic_t g_stop;
static void on_sig(int s) { (void)s; g_stop = 1; }

int main(int argc, char **argv)
{
    uint64_t seed = 42;
    int warp = 8;
    double warp_until = NADI_CAL_END_S + 10.0;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "-s") && i + 1 < argc) seed = strtoull(argv[++i], 0, 10);
        else if (!strcmp(argv[i], "-w") && i + 1 < argc) warp = atoi(argv[++i]);
        else if (!strcmp(argv[i], "-W") && i + 1 < argc) warp_until = atof(argv[++i]);
    }
    if (warp < 1) warp = 1;
    signal(SIGINT, on_sig);
    signal(SIGTERM, on_sig);

    rt_log_open("nadi_engine");
    g_shm = nadi_shm_open(0);
    if (!g_shm) { rt_log(1, "shared memory not found (start nadi_super)"); return 1; }

    rt_set_fifo(55);
    rt_lock_memory();
    if (rt_dev_start("/dev/nadi/fault", 0666, dev_fault_read, dev_fault_write) == 0)
        rt_log(0, "fault injection at /dev/nadi/fault");

    struct nadi_scenario sc;
    nadi_scenario_demo(&sc);
    uint64_t rng = seed;
    struct nadi_params p;
    nadi_params_nominal(&p);
    nadi_params_perturb(&p, &rng, 0.03);      /* this particular engine */

    struct nadi_inputs in;
    nadi_scenario_inputs(&sc, 0, &in);
    struct nadi_state st;
    nadi_state_init(&st, &in);

    struct nadi_cmd cmd;
    SHM_READ(g_shm, cmd, &cmd);
    uint32_t seen_fault = cmd.fault_seq, seen_reset = cmd.reset_seq;

    struct rt_timer *tm = rt_timer_start(10000000ull, 55);
    double t = 0.0;
    uint64_t seq = 0;
    double meas[NADI_NCH];
    printf("nadi_engine: running (seed %llu, warp %dx until t=%.0f s)\n",
           (unsigned long long)seed, warp, warp_until);
    fflush(stdout);

    int my_prio = rt_current_prio();
    while (!g_stop) {
        rt_timer_wait(tm);
        uint64_t wake = rt_now_ns();

        /* commands */
        SHM_READ(g_shm, cmd, &cmd);
        if (cmd.reset_seq != seen_reset) {          /* new flight */
            seen_reset = cmd.reset_seq;
            t = 0; g_fault = F_NONE; g_onset = -1;
            rt_log(0, "new flight");
            nadi_scenario_inputs(&sc, 0, &in);
            nadi_state_init(&st, &in);
        }
        if (cmd.fault_seq != seen_fault) {
            seen_fault = cmd.fault_seq;
            dev_fault_write(cmd.fault < 0 ? "clear" : nadi_fault_name[cmd.fault], 0);
            g_pending_ramp = cmd.ramp_s > 5 ? cmd.ramp_s : 120;
        }
        int pf = __atomic_exchange_n(&g_pending_fault, -2, __ATOMIC_ACQ_REL);
        if (pf >= 0) {
            g_fault = pf; g_ramp = g_pending_ramp; g_onset = pf == F_NONE ? -1 : t;
            rt_kev(KEV_ENGINE_FAULT, pf == F_NONE ? -1 : pf, (int)g_ramp);
            if (pf == F_NONE) rt_log(0, "t=%.1f fault cleared", t);
            else rt_log(1, "t=%.1f fault injected: %s, ramp %.0f s", t, nadi_fault_name[pf], g_ramp);
        }

        int steps = t < warp_until ? warp : 1;
        struct nadi_fault_effects fx;
        double sev = 0;
        for (int k = 0; k < steps; k++) {
            t += NADI_DT;
            nadi_scenario_inputs(&sc, t, &in);
            sev = 0;
            if (g_fault != F_NONE && g_onset >= 0) {
                double x = (t - g_onset) / g_ramp;
                sev = x <= 0 ? 0 : (x >= 1 ? 1 : pow(x, 1.3));
            }
            nadi_fault_effects(g_fault, sev, &fx);
            nadi_step(&st, &p, &in, &fx);
        }
        g_t = t;
        nadi_observe(&st, &fx, meas);
        for (int c = 0; c < NADI_NCH; c++) meas[c] += nadi_noise_sigma[c] * nadi_rand_n(&rng);

        SHM_WRITE(g_shm, frame, {
            g_shm->frame.seq = ++seq;
            g_shm->frame.t = t;
            memcpy(g_shm->frame.meas, meas, sizeof meas);
            g_shm->frame.in = in;
            g_shm->frame.truth_fault = g_fault;
            g_shm->frame.truth_severity = sev;
            g_shm->frame.truth_onset_t = g_onset;
            g_shm->frame.warp = steps;
        });
        nadi_trace(g_shm, TR_ENGINE, my_prio, TRK_RUN, wake, rt_now_ns(), 0);
    }
    return 0;
}
