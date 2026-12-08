/*
 * Nadi - shared state between the onboard processes.
 *
 * One POSIX shared-memory object (/nadi). Every section has exactly one
 * writer and is protected by a sequence lock, so readers never block the
 * writer: the twin (highest priority) can never be held up by a slow
 * dashboard or a crashed diagnosis process.
 *
 *   nadi_engine  -> frame      (sensor frame + pilot inputs)
 *   nadi_twin    -> health     (twin prediction, residuals, verdict, timing)
 *   nadi_diag    -> diag       (fault class, time to limit)
 *   nadi_bridge  -> cmd        (fault injection / chaos from the dashboard)
 *   nadi_super   -> sup        (process table, restarts)
 */
#ifndef NADI_SHM_H
#define NADI_SHM_H

#include <stdint.h>
#include <string.h>
#include "../core/engine_model.h"
#include "../core/detector.h"

#define NADI_SHM_NAME    "/nadi"
#define NADI_SHM_MAGIC   0x4E414449u      /* "NADI" */
#define NADI_SHM_VERSION 5

#define NADI_HIST_BUCKETS 16

struct nadi_frame {
    uint64_t seq;
    double   t;                       /* simulated engine time, s     */
    double   meas[NADI_NCH];
    struct nadi_inputs in;
    /* ground truth, for the dashboard only. The twin never reads it. */
    int      truth_fault;
    double   truth_severity;
    double   truth_onset_t;
    int      warp;
};

struct nadi_health {
    double   t;
    int      level;                   /* enum nadi_level */
    double   calib_progress;          /* 0..1 */
    double   score;
    int      worst_ch;
    double   alert_t;  int alert_ch;
    double   redline_t; int redline_ch; int redline_now;
    int      unsure;
    double   meas[NADI_NCH], pred[NADI_NCH], sigma[NADI_NCH];
    double   z[NADI_NCH], zf[NADI_NCH], cpos[NADI_NCH], cneg[NADI_NCH];
    /* real-time loop statistics of the twin (wall clock) */
    uint64_t loops, deadline_misses, stale_frames;
    double   period_us_min, period_us_max, period_us_avg;
    double   exec_us_max, exec_us_avg;
    uint32_t period_hist[NADI_HIST_BUCKETS];  /* |period-10ms| buckets of 25 us */
    int      rt_policy;               /* what the OS actually granted */
    int      rt_priority;
    int      timer_kind;              /* 1 = QNX timer pulse, 0 = clock_nanosleep */
    int      cpu;                     /* CPU the last loop ran on */
    uint32_t cpu_moves;               /* loops that ran on a different CPU than the one before */
};

struct nadi_diag_out {
    double   t;
    int      cls;
    double   prob[NADI_NFAULT];
    double   confidence;
    double   ttl_s;  int ttl_ch;
    uint64_t runs;
    int      rt_policy;               /* SCHED_SPORADIC on QNX */
    double   budget_ms, period_ms;
    int      chaos_active;            /* 1 hog, 2 hang, 3 escalate */
    /* last privilege-escalation test: asked for esc_req, ran at esc_got,
       esc_err = errno of the request (0 = the OS granted it) */
    int      esc_req, esc_got, esc_err;
    uint32_t esc_seq;
};

enum nadi_chaos { CHAOS_NONE = 0, CHAOS_HOG, CHAOS_HANG, CHAOS_CRASH, CHAOS_KILL_TWIN, CHAOS_ESCALATE };

struct nadi_cmd {
    uint32_t fault_seq;  int fault; double ramp_s;      /* -1 fault = clear */
    uint32_t chaos_seq;  int chaos;
    uint32_t reset_seq;
};

#define NADI_NPROC 4
enum { P_ENGINE = 0, P_TWIN, P_DIAG, P_BRIDGE };
extern const char *const nadi_proc_name[NADI_NPROC];

struct nadi_sup {
    int      pid[NADI_NPROC];
    uint64_t runmask[NADI_NPROC];     /* CPUs each process may run on (0 = any) */
    char     sectype[NADI_NPROC][24]; /* security-policy type it was started as */
    int      ncpu;                    /* CPUs on this machine */
    int      secpol;                  /* 1 if a QNX security policy is in force */
    uint32_t restarts[NADI_NPROC];
    double   last_restart_wall[NADI_NPROC];
    char     last_reason[NADI_NPROC][48];
    double   start_wall;
};

/* ---- execution trace ------------------------------------------------------
 * Every process appends one event per activation (start and end time on the
 * monotonic clock, the priority it actually ran at). Multi-writer ring: a slot
 * is claimed with an atomic increment; `seq` is written last so a reader can
 * tell a finished event from one being filled. The dashboard draws this as a
 * scheduler trace, and the chaos campaign computes the twin's timing from it. */
#define NADI_TRACE_N 8192
enum { TR_ENGINE = 0, TR_TWIN, TR_DIAG, TR_BRIDGE, TR_SUPER, TR_N };
enum { TRK_RUN = 0, TRK_HOG = 1, TRK_RESTART = 2 };
struct nadi_trace_ev {
    volatile uint64_t seq;            /* index + 1 once complete */
    uint64_t t0_ns, t1_ns;
    uint8_t  who, prio, kind, cpu;    /* cpu: where it ran (at the end) */
    uint32_t aux;
};
struct nadi_trace {
    volatile uint64_t head;
    struct nadi_trace_ev ev[NADI_TRACE_N];
};

struct nadi_shm {
    uint32_t magic, version;
    volatile uint32_t frame_lock;   struct nadi_frame    frame;
    volatile uint32_t health_lock;  struct nadi_health   health;
    volatile uint32_t diag_lock;    struct nadi_diag_out diag;
    volatile uint32_t cmd_lock;     struct nadi_cmd      cmd;
    volatile uint32_t sup_lock;     struct nadi_sup      sup;
    volatile uint64_t diag_heartbeat_ns;
    volatile uint64_t twin_heartbeat_ns;
    struct nadi_trace trace;
};

int rt_cpu_now(void);

static inline void nadi_trace(struct nadi_shm *s, int who, int prio, int kind,
                              uint64_t t0, uint64_t t1, uint32_t aux)
{
    uint64_t i = __atomic_fetch_add(&s->trace.head, 1, __ATOMIC_ACQ_REL);
    struct nadi_trace_ev *e = &s->trace.ev[i % NADI_TRACE_N];
    __atomic_store_n(&e->seq, 0, __ATOMIC_RELEASE);
    e->t0_ns = t0; e->t1_ns = t1;
    e->who = (uint8_t)who; e->prio = (uint8_t)prio; e->kind = (uint8_t)kind; e->aux = aux;
    e->cpu = (uint8_t)rt_cpu_now();
    __atomic_store_n(&e->seq, i + 1, __ATOMIC_RELEASE);
}

/* Open (and with create=1, create and size) the shared object. */
struct nadi_shm *nadi_shm_open(int create);
void nadi_shm_unlink(void);

/* ---- sequence lock: single writer, many lock-free readers ------------- */
static inline void seq_write_begin(volatile uint32_t *l)
{
    __atomic_add_fetch(l, 1, __ATOMIC_ACQ_REL);   /* odd: write in progress */
    __atomic_thread_fence(__ATOMIC_SEQ_CST);
}
static inline void seq_write_end(volatile uint32_t *l)
{
    __atomic_thread_fence(__ATOMIC_SEQ_CST);
    __atomic_add_fetch(l, 1, __ATOMIC_ACQ_REL);   /* even: stable */
}
/* Copy a section consistently. Returns 0 if it gave up (writer died
 * mid-write, which the supervisor will notice). */
static inline int seq_read(volatile uint32_t *l, void *dst, const void *src, size_t n)
{
    for (int tries = 0; tries < 1000; tries++) {
        uint32_t a = __atomic_load_n(l, __ATOMIC_ACQUIRE);
        if (a & 1u) continue;
        __atomic_thread_fence(__ATOMIC_SEQ_CST);
        memcpy(dst, src, n);
        __atomic_thread_fence(__ATOMIC_SEQ_CST);
        if (__atomic_load_n(l, __ATOMIC_ACQUIRE) == a) return 1;
    }
    return 0;
}

#define SHM_WRITE(shm, sec, body) do { \
    seq_write_begin(&(shm)->sec##_lock); body; seq_write_end(&(shm)->sec##_lock); } while (0)
#define SHM_READ(shm, sec, dst) seq_read(&(shm)->sec##_lock, (dst), (const void *)&(shm)->sec, sizeof (shm)->sec)

#endif
