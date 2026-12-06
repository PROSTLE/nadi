/*
 * nadi_ctl - command line for a running Nadi.
 *
 *   nadi_ctl status
 *   nadi_ctl fault oil_filter_clog [ramp_s]     (or: fault clear)
 *   nadi_ctl chaos hog|hang|crash
 *   nadi_ctl reset
 *
 * On QNX the same is available through the resource managers:
 *   cat /dev/nadi/health ;  echo "coolant_loss 90" > /dev/nadi/fault
 */
#include "nadi_shm.h"
#include "rt.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(int argc, char **argv)
{
    struct nadi_shm *shm = nadi_shm_open(0);
    if (!shm) { fprintf(stderr, "Nadi is not running (start nadi_super)\n"); return 1; }
    const char *cmd = argc > 1 ? argv[1] : "status";

    if (!strcmp(cmd, "fault") && argc > 2) {
        int f = -2;
        if (!strcmp(argv[2], "clear")) f = -1;
        for (int k = 1; k < NADI_NFAULT; k++) if (!strcmp(argv[2], nadi_fault_name[k])) f = k;
        if (f == -2) {
            fprintf(stderr, "faults:");
            for (int k = 1; k < NADI_NFAULT; k++) fprintf(stderr, " %s", nadi_fault_name[k]);
            fprintf(stderr, " clear\n");
            return 2;
        }
        double ramp = argc > 3 ? atof(argv[3]) : 120;
        SHM_WRITE(shm, cmd, { shm->cmd.fault = f; shm->cmd.ramp_s = ramp; shm->cmd.fault_seq++; });
        printf("injected %s (full severity after %.0f s)\n", argv[2], ramp);
        return 0;
    }
    if (!strcmp(cmd, "chaos") && argc > 2) {
        int c = !strcmp(argv[2], "hog") ? CHAOS_HOG : !strcmp(argv[2], "hang") ? CHAOS_HANG :
                !strcmp(argv[2], "crash") ? CHAOS_CRASH : 0;
        if (!c) { fprintf(stderr, "chaos: hog | hang | crash\n"); return 2; }
        SHM_WRITE(shm, cmd, { shm->cmd.chaos = c; shm->cmd.chaos_seq++; });
        printf("chaos %s sent to nadi_diag\n", argv[2]);
        return 0;
    }
    if (!strcmp(cmd, "reset")) {
        SHM_WRITE(shm, cmd, shm->cmd.reset_seq++);
        printf("new flight\n");
        return 0;
    }

    struct nadi_health h; struct nadi_diag_out d; struct nadi_sup s;
    SHM_READ(shm, health, &h); SHM_READ(shm, diag, &d); SHM_READ(shm, sup, &s);
    printf("t=%.0f s  level=%s  score=%.2f  learning=%.0f%%\n", h.t, nadi_level_name[h.level & 3],
           h.score, 100 * h.calib_progress);
    printf("Nadi alert: %s   redline alarm: %s\n",
           h.alert_t >= 0 ? "yes" : "no", h.redline_t >= 0 ? "yes" : "no");
    if (h.alert_t >= 0) printf("  alert at t=%.0f s on %s\n", h.alert_t, nadi_ch_name[h.alert_ch]);
    if (h.redline_t >= 0) printf("  redline at t=%.0f s on %s\n", h.redline_t, nadi_ch_name[h.redline_ch]);
    if (d.cls > 0) printf("diagnosis: %s (%.0f%%)\n", nadi_fault_label[d.cls], 100 * d.confidence);
    if (d.ttl_s > 0) printf("time to %s limit: %.0f s\n", nadi_ch_name[d.ttl_ch], d.ttl_s);
    printf("twin loop: %s prio %d, period %.1f/%.1f/%.1f us (min/avg/max), misses %llu of %llu\n",
           rt_policy_name(h.rt_policy), h.rt_priority, h.period_us_min, h.period_us_avg, h.period_us_max,
           (unsigned long long)h.deadline_misses, (unsigned long long)h.loops);
    for (int i = 0; i < NADI_NPROC; i++)
        printf("  %-12s pid %-7d restarts %u %s\n", nadi_proc_name[i], s.pid[i], s.restarts[i], s.last_reason[i]);
    return 0;
}
