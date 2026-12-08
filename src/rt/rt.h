/*
 * Nadi - thin real-time platform layer.
 *
 * On QNX 8.0 (__QNX__) these map to native services:
 *   rt_timer_*      -> a kernel timer that delivers a PULSE to a private
 *                      channel; the twin blocks in MsgReceivePulse()
 *   rt_set_fifo     -> SCHED_FIFO priority
 *   rt_set_sporadic -> SCHED_SPORADIC: a CPU budget per replenishment period,
 *                      the QNX 8.0 way to cap a workload now that the
 *                      adaptive partitioning scheduler is not in 8.0
 *   rt_drop_abilities -> procmgr_ability(): lock the process out of raising
 *                      its priority or attaching new paths
 *   rt_dev_start    -> a resource manager: a path under /dev that any tool
 *                      can open/read/write (cat, echo, the autopilot)
 *   rt_spawn        -> posix_spawn() with a CPU runmask (processor affinity)
 *                      and a security-policy type for the child
 *   rt_kev*         -> TraceEvent() user events: Nadi's own events appear in
 *                      the QNX System Profiler next to the kernel's
 *                      (capture with `tracelogger`)
 * On Linux they fall back to POSIX equivalents (or do nothing), so the same
 * code can be developed and tested on a laptop.
 */
#ifndef NADI_RT_H
#define NADI_RT_H

#include <stdint.h>
#include <stddef.h>

uint64_t rt_now_ns(void);
double   rt_wall_s(void);

int  rt_set_fifo(int prio);                     /* 0 on success */
int  rt_set_background(int prio);              /* low priority, best effort */
int  rt_set_sporadic(int prio, int low_prio, double budget_ms, double period_ms);
int  rt_current_policy(int *prio);              /* returns policy */
int  rt_current_prio(void);                     /* priority running right now */

/* Event log. On QNX it goes to the system logger (slog2: read it with
   `slog2info -b <name>`), and always to stdout/stderr. rt_log_open() must run
   before rt_drop_abilities(). */
void rt_log_open(const char *name);
void rt_log(int warn, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
const char *rt_policy_name(int policy);
void rt_lock_memory(void);
void rt_drop_abilities(void);

/* CPUs. rt_cpu_now() is the CPU this thread is running on. */
int  rt_cpu_count(void);
int  rt_cpu_now(void);

/* Start a program. runmask: bit n = may run on CPU n (0 = any CPU).
   sectype: security-policy type name for the child, used only when a QNX
   security policy is in force (NULL = inherit). prio > 0: the child starts at
   this priority instead of inheriting the parent's, so a low-priority child
   never holds a priority it is not allowed to use. Returns the pid or -1. */
int  rt_spawn(const char *path, char *const argv[], uint64_t runmask, const char *sectype, int prio);
int  rt_secpol_active(void);                    /* 1 if a policy is loaded */

/* QNX System Profiler user events (no-ops elsewhere). Codes 0..1023. */
enum {
    KEV_LOG = 1,            /* string: every rt_log() line          */
    KEV_TWIN_LOOP = 100,    /* a = execution us, b = health level   */
    KEV_DIAG_RUN = 110,     /* a = fault class, b = priority        */
    KEV_DIAG_HOG = 111,     /* a = priority now, b = slice us       */
    KEV_SUPER_RESTART = 120,/* a = process index, b = new pid       */
    KEV_ENGINE_FAULT = 130  /* a = fault id (-1 clear), b = ramp s  */
};
void rt_kev(int code, int a, int b);

/* Periodic activation. */
struct rt_timer;
struct rt_timer *rt_timer_start(uint64_t period_ns, int pulse_prio);
int  rt_timer_wait(struct rt_timer *t);         /* blocks until next period */
int  rt_timer_kind(const struct rt_timer *t);   /* 1 = QNX pulse */

/* A device path served by this process (QNX resource manager).
 * read_fn fills buf and returns the number of bytes.
 * write_fn receives what a client wrote. Either may be NULL.
 * Returns 0 on success, -1 if unsupported on this OS. */
typedef int  (*rt_read_fn)(char *buf, size_t cap);
typedef void (*rt_write_fn)(const char *buf, size_t len);
int rt_dev_start(const char *path, int mode, rt_read_fn r, rt_write_fn w);

#endif
