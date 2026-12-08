/*
 * nadi_diag - names the fault and estimates the time to a limit.
 *
 * Deliberately a separate, untrusted, budget-limited process:
 *   - SCHED_SPORADIC on QNX: it may use 20 ms of CPU per 100 ms at
 *     priority 20, then drops to priority 5. However badly it behaves, it
 *     cannot take more than its budget at its normal priority.
 *   - It drops the ability to raise its priority or attach new paths.
 *   - It writes a heartbeat; nadi_super restarts it if it crashes or hangs.
 *   - The twin never waits for it: if diag dies, detection keeps running and
 *     only the fault NAME and the time-to-limit go blank until it is back.
 *
 * Chaos switches (from the dashboard or nadi_ctl) let you prove all of that:
 *   hog   - spin the CPU for 15 s
 *   hang  - stop answering (heartbeat stops)
 *   crash - segfault
 */
#define _GNU_SOURCE
#include "../core/diag.h"
#include "nadi_shm.h"
#include "rt.h"
#include <sched.h>          /* SCHED_SPORADIC */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define DIAG_PRIO      20
#define DIAG_LOW_PRIO  5
#define BUDGET_MS      20.0
#define PERIOD_MS      100.0

static volatile sig_atomic_t g_stop;
static void on_sig(int s) { (void)s; g_stop = 1; }

int main(void)
{
    signal(SIGINT, on_sig);
    signal(SIGTERM, on_sig);
    struct nadi_shm *shm = nadi_shm_open(0);
    rt_log_open("nadi_diag");
    if (!shm) { rt_log(1, "shared memory not found"); return 1; }

    rt_set_sporadic(DIAG_PRIO, DIAG_LOW_PRIO, BUDGET_MS, PERIOD_MS);
    rt_drop_abilities();
    int prio = 0, pol = rt_current_policy(&prio);
#ifdef SCHED_SPORADIC
    if (pol == SCHED_SPORADIC)
        rt_log(0, "SCHED_SPORADIC priority %d, budget %.0f ms per %.0f ms, then priority %d",
               prio, BUDGET_MS, PERIOD_MS, DIAG_LOW_PRIO);
    else
#endif
        rt_log(0, "%s priority %d (no sporadic server on this OS)", rt_policy_name(pol), prio);
    fflush(stdout);

    struct nadi_diag g;
    nadi_diag_init(&g);
    int last_cls = F_NONE;
    struct nadi_detector d;
    nadi_det_init(&d);
    struct nadi_health h;
    struct nadi_cmd cmd;
    SHM_READ(shm, cmd, &cmd);
    uint32_t seen_chaos = cmd.chaos_seq;
    double last_t = -1;
    uint64_t runs = 0;
    struct rt_timer *tm = rt_timer_start(250000000ull, DIAG_PRIO);   /* 4 Hz */

    while (!g_stop) {
        rt_timer_wait(tm);
        __atomic_store_n(&shm->diag_heartbeat_ns, rt_now_ns(), __ATOMIC_RELEASE);

        SHM_READ(shm, cmd, &cmd);
        int chaos = 0;
        if (cmd.chaos_seq != seen_chaos) { seen_chaos = cmd.chaos_seq; chaos = cmd.chaos; }
        if (chaos == CHAOS_CRASH) {
            rt_log(1, "chaos: crashing on purpose");
            volatile int *bad = NULL;
            *bad = 1;                                   /* SIGSEGV */
        }
        if (chaos == CHAOS_HANG) {
            rt_log(1, "chaos: hanging (no heartbeat)");
            SHM_WRITE(shm, diag, shm->diag.chaos_active = 2);
            for (;;) pause();
        }
        if (chaos == CHAOS_HOG) {
            rt_log(1, "chaos: spinning the CPU for 15 s");
            SHM_WRITE(shm, diag, shm->diag.chaos_active = 1);
            uint64_t end = rt_now_ns() + 15000000000ull;
            volatile double x = 1.0;
            /* Spin, but log the CPU time we actually get in ~5 ms slices with the
               priority we ran at: under SCHED_SPORADIC the trace shows the budget
               running out and the priority falling to the low level. */
            uint64_t s0 = rt_now_ns();
            int sp = rt_current_prio();
            while (rt_now_ns() < end) {
                x = x * 1.0000001 + 1e-9;
                uint64_t now = rt_now_ns();
                __atomic_store_n(&shm->diag_heartbeat_ns, now, __ATOMIC_RELEASE);
                int cp = rt_current_prio();
                if (now - s0 >= 5000000ull || cp != sp) {
                    nadi_trace(shm, TR_DIAG, sp, TRK_HOG, s0, now, 0);
                    rt_kev(KEV_DIAG_HOG, sp, (int)((now - s0) / 1000));
                    s0 = now; sp = cp;
                }
            }
            SHM_WRITE(shm, diag, shm->diag.chaos_active = 0);
        }

        if (chaos == CHAOS_ESCALATE) {
            /* A compromised or buggy diagnosis tries to take the CPU from the
               sensor bus and the twin by raising itself to FIFO 62. Whether the
               OS allows it is decided by the abilities it dropped at start-up
               and, on the hardened image, by procnto -P (the highest priority an
               unprivileged process may use) and the security policy. */
            const int want = 62;
            int rc = rt_set_fifo(want);
            int got = rt_current_prio();
            SHM_WRITE(shm, diag, {
                shm->diag.chaos_active = 3;
                shm->diag.esc_req = want; shm->diag.esc_got = got; shm->diag.esc_err = rc;
                shm->diag.esc_seq++;
            });
            if (got >= want)
                rt_log(1, "chaos: escalation to priority %d GRANTED - spinning 5 s above the sensor bus", got);
            else
                rt_log(0, "chaos: escalation to priority %d refused (%s), running at %d - spinning 5 s",
                       want, rc ? strerror(rc) : "clamped", got);
            uint64_t end = rt_now_ns() + 5000000000ull, s0 = rt_now_ns();
            volatile double x = 1.0;
            while (rt_now_ns() < end) {
                x = x * 1.0000001 + 1e-9;
                uint64_t now = rt_now_ns();
                __atomic_store_n(&shm->diag_heartbeat_ns, now, __ATOMIC_RELEASE);
                if (now - s0 >= 5000000ull) {
                    int cp = rt_current_prio();
                    nadi_trace(shm, TR_DIAG, cp, TRK_HOG, s0, now, 1);
                    rt_kev(KEV_DIAG_HOG, cp, (int)((now - s0) / 1000));
                    s0 = now;
                }
            }
            /* lowering a priority needs no privilege: back to the sporadic server */
            rt_set_sporadic(DIAG_PRIO, DIAG_LOW_PRIO, BUDGET_MS, PERIOD_MS);
            SHM_WRITE(shm, diag, shm->diag.chaos_active = 0);
        }

        uint64_t t_run = rt_now_ns();
        if (!SHM_READ(shm, health, &h) || h.t == last_t) continue;
        if (h.t + 1e-6 < last_t) nadi_diag_init(&g);           /* new flight */
        last_t = h.t;

        /* rebuild the detector view the classifier needs */
        d.level = h.level;
        memcpy(d.meas1, h.meas, sizeof d.meas1);
        memcpy(d.zf, h.zf, sizeof d.zf);
        memcpy(d.cpos, h.cpos, sizeof d.cpos);
        memcpy(d.cneg, h.cneg, sizeof d.cneg);
        nadi_diag_update(&g, &d);
        runs++;
        if (g.cls != last_cls) {
            if (g.cls != F_NONE)
                rt_log(1, "t=%.1f diagnosis: %s (%.0f%%)", h.t, nadi_fault_label[g.cls], 100 * g.confidence);
            last_cls = g.cls;
        }

        SHM_WRITE(shm, diag, {
            shm->diag.t = h.t;
            shm->diag.cls = g.cls;
            memcpy(shm->diag.prob, g.prob, sizeof g.prob);
            shm->diag.confidence = g.confidence;
            shm->diag.ttl_s = g.ttl_s;
            shm->diag.ttl_ch = g.ttl_ch;
            shm->diag.runs = runs;
            shm->diag.rt_policy = pol;
            shm->diag.budget_ms = BUDGET_MS;
            shm->diag.period_ms = PERIOD_MS;
        });
        int cp = rt_current_prio();
        nadi_trace(shm, TR_DIAG, cp, TRK_RUN, t_run, rt_now_ns(), (uint32_t)g.cls);
        rt_kev(KEV_DIAG_RUN, g.cls, cp);
    }
    return 0;
}
