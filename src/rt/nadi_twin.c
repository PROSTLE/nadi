/*
 * nadi_twin - the onboard digital twin. The heart of Nadi.
 *
 * Highest-priority process on the box. Every 10 ms a QNX kernel timer
 * delivers a pulse; the twin wakes, takes the newest sensor frame, advances
 * its own physics model of the engine with the same pilot inputs, compares
 * prediction with measurement and updates the fault detector.
 *
 *   - Activation:  timer -> pulse -> MsgReceivePulse()     (rt.c)
 *   - Priority:    SCHED_FIFO 60, memory locked, abilities dropped after start
 *   - Output:      shared memory (lock-free seqlock) and /dev/nadi/health,
 *                  a resource manager any process can read:
 *                      cat /dev/nadi/health
 *   - It measures its own wake-up jitter and publishes it, so the claim
 *     "the twin is never late" is checked, not asserted.
 */
#define _GNU_SOURCE
#include "../core/engine_model.h"
#include "../core/detector.h"
#include "nadi_shm.h"
#include "rt.h"
#include <math.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define TWIN_PRIO      60
#define PERIOD_NS      10000000ull
#define MAX_CATCHUP    64

static struct nadi_shm *g_shm;

static int health_text(char *buf, size_t cap)
{
    struct nadi_health h;
    struct nadi_diag_out dg;
    struct nadi_sup su;
    if (!SHM_READ(g_shm, health, &h)) return snprintf(buf, cap, "busy\n");
    SHM_READ(g_shm, diag, &dg);
    SHM_READ(g_shm, sup, &su);
    int n = snprintf(buf, cap,
        "t=%.1f level=%s score=%.2f calib=%.0f%%\n"
        "alert_t=%.1f alert_ch=%s redline_t=%.1f\n"
        "diagnosis=%s confidence=%.2f time_to_limit_s=%.0f (%s)\n"
        "twin_period_us min=%.1f avg=%.1f max=%.1f misses=%llu loops=%llu policy=%s/%d timer=%s\n"
        "twin_cpu=%d moves=%u runmask=0x%llx of %d cpus, secpol=%s\n",
        h.t, nadi_level_name[h.level], h.score, 100 * h.calib_progress,
        h.alert_t, h.alert_ch >= 0 ? nadi_ch_name[h.alert_ch] : "-", h.redline_t,
        dg.cls > 0 ? nadi_fault_name[dg.cls] : "-", dg.confidence, dg.ttl_s,
        dg.ttl_ch >= 0 ? nadi_ch_name[dg.ttl_ch] : "-",
        h.period_us_min, h.period_us_avg, h.period_us_max,
        (unsigned long long)h.deadline_misses, (unsigned long long)h.loops,
        rt_policy_name(h.rt_policy), h.rt_priority, h.timer_kind ? "pulse" : "nanosleep",
        h.cpu, h.cpu_moves, (unsigned long long)su.runmask[P_TWIN], su.ncpu, su.secpol ? su.sectype[P_TWIN] : "off");
    for (int c = 0; c < NADI_NCH && n < (int)cap; c++)
        n += snprintf(buf + n, cap - n, "%-5s meas=%9.2f twin=%9.2f z=%6.2f\n",
                      nadi_ch_name[c], h.meas[c], h.pred[c], h.z[c]);
    return n < (int)cap ? n : (int)cap - 1;
}

static volatile sig_atomic_t g_stop;
static void on_sig(int s) { (void)s; g_stop = 1; }

int main(void)
{
    signal(SIGINT, on_sig);
    signal(SIGTERM, on_sig);
    rt_log_open("nadi_twin");
    g_shm = nadi_shm_open(0);
    if (!g_shm) { rt_log(1, "shared memory not found"); return 1; }

    int ok = rt_set_fifo(TWIN_PRIO);
    rt_lock_memory();
    if (rt_dev_start("/dev/nadi/health", 0444, health_text, NULL) == 0)
        rt_log(0, "health at /dev/nadi/health");
    struct rt_timer *tm = rt_timer_start(PERIOD_NS, TWIN_PRIO);
    rt_drop_abilities();          /* nothing below needs to change priority */

    struct nadi_params p;
    nadi_params_nominal(&p);      /* the twin only knows the nominal engine */
    struct nadi_state st;
    struct nadi_detector det;
    nadi_det_init(&det);

    struct nadi_frame fr;
    uint64_t last_seq = 0;
    double twin_t = -1.0;

    /* timing stats */
    struct nadi_health hs;
    memset(&hs, 0, sizeof hs);
    hs.period_us_min = 1e9;
    hs.rt_policy = rt_current_policy(&hs.rt_priority);
    hs.timer_kind = rt_timer_kind(tm);
    double sum_period = 0, sum_exec = 0;
    uint64_t prev = rt_now_ns();
    double twin_out[NADI_NCH];

    rt_log(0, "%s priority %d (%s), timer=%s", rt_policy_name(hs.rt_policy),
           hs.rt_priority, ok == 0 ? "granted" : "not granted: run as root for real-time",
           hs.timer_kind ? "QNX pulse" : "clock_nanosleep");
    int last_level = -1, last_redline = 0;

    while (!g_stop) {
        rt_timer_wait(tm);
        uint64_t wake = rt_now_ns();
        double period_us = (wake - prev) / 1000.0;
        prev = wake;

        if (!SHM_READ(g_shm, frame, &fr) || fr.seq == last_seq) {
            hs.stale_frames++;
        } else {
            last_seq = fr.seq;
            if (twin_t < 0 || fr.t + 1e-9 < twin_t) {      /* first frame, or new flight */
                nadi_state_init(&st, &fr.in);
                nadi_det_init(&det);
                twin_t = fr.t - NADI_DT;
            }
            int steps = (int)lround((fr.t - twin_t) / NADI_DT);
            if (steps < 1) steps = 1;
            if (steps > MAX_CATCHUP) steps = MAX_CATCHUP;
            int fresh = 0;
            for (int k = 0; k < steps; k++) {
                twin_t += NADI_DT;
                nadi_step(&st, &p, &fr.in, NULL);
                nadi_observe(&st, NULL, twin_out);
                fresh |= nadi_det_feed(&det, twin_t, fr.in.oat_c, st.turbo_sat, fr.meas, twin_out);
            }
            twin_t = fr.t;
            if (fresh) {
                hs.t = det.t_s;
                hs.level = det.level;
                hs.calib_progress = det.calibrated ? 1.0 :
                    fmin(1.0, fmax(0.0, det.t_s / NADI_CAL_END_S));
                hs.score = det.score;
                hs.worst_ch = det.worst_ch;
                hs.alert_t = det.alert_t; hs.alert_ch = det.alert_ch;
                hs.redline_t = det.redline_t; hs.redline_ch = det.redline_ch;
                hs.redline_now = det.redline_now;
                hs.unsure = st.turbo_sat;
                memcpy(hs.meas, det.meas1, sizeof hs.meas);
                memcpy(hs.pred, det.pred1, sizeof hs.pred);
                memcpy(hs.sigma, det.sigma, sizeof hs.sigma);
                if (!det.calibrated) memset(hs.sigma, 0, sizeof hs.sigma);   /* no band while learning */
                memcpy(hs.z, det.z, sizeof hs.z);
                memcpy(hs.zf, det.zf, sizeof hs.zf);
                memcpy(hs.cpos, det.cpos, sizeof hs.cpos);
                memcpy(hs.cneg, det.cneg, sizeof hs.cneg);
                if (hs.level != last_level) {
                    if (last_level >= 0 || hs.level != 0)
                        rt_log(hs.level >= 2, "t=%.1f health %s -> %s (worst %s, score %.2f)", hs.t,
                               last_level >= 0 ? nadi_level_name[last_level] : "-", nadi_level_name[hs.level],
                               hs.worst_ch >= 0 ? nadi_ch_name[hs.worst_ch] : "-", hs.score);
                    last_level = hs.level;
                }
                if (hs.redline_now && !last_redline)
                    rt_log(1, "t=%.1f REDLINE on %s", hs.t, hs.redline_ch >= 0 ? nadi_ch_name[hs.redline_ch] : "-");
                last_redline = hs.redline_now;
            }
        }

        /* timing */
        double exec_us = (rt_now_ns() - wake) / 1000.0;
        if (hs.loops > 0) {
            if (period_us < hs.period_us_min) hs.period_us_min = period_us;
            if (period_us > hs.period_us_max) hs.period_us_max = period_us;
            sum_period += period_us;
            double dev = fabs(period_us - PERIOD_NS / 1000.0);
            int b = (int)(dev / 25.0);
            if (b >= NADI_HIST_BUCKETS) b = NADI_HIST_BUCKETS - 1;
            hs.period_hist[b]++;
            if (period_us > 1.5 * PERIOD_NS / 1000.0) hs.deadline_misses++;
        }
        int cpu = rt_cpu_now();
        if (hs.loops > 0 && cpu != hs.cpu) hs.cpu_moves++;
        hs.cpu = cpu;
        if (exec_us > hs.exec_us_max) hs.exec_us_max = exec_us;
        sum_exec += exec_us;
        hs.loops++;
        if (hs.loops > 1) hs.period_us_avg = sum_period / (hs.loops - 1);
        hs.exec_us_avg = sum_exec / hs.loops;

        SHM_WRITE(g_shm, health, g_shm->health = hs);
        uint64_t done = rt_now_ns();
        __atomic_store_n(&g_shm->twin_heartbeat_ns, done, __ATOMIC_RELEASE);
        nadi_trace(g_shm, TR_TWIN, hs.rt_priority, TRK_RUN, wake, done, 0);
        rt_kev(KEV_TWIN_LOOP, (int)exec_us, hs.level);
    }
    return 0;
}
