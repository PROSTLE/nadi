/* Nadi - real-time platform layer. See rt.h. */
#define _GNU_SOURCE
#include "rt.h"
#include "nadi_shm.h"

#include <errno.h>
#include <stdarg.h>
#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#ifdef __QNX__
#include <sys/neutrino.h>
#include <sys/siginfo.h>
#include <sys/procmgr.h>
#include <sys/iofunc.h>
#include <sys/dispatch.h>
#include <sys/slog2.h>
#include <sys/trace.h>
#include <sys/syspage.h>
#include <secpol/secpol.h>
#endif
#include <spawn.h>

const char *const nadi_proc_name[NADI_NPROC] = { "nadi_engine", "nadi_twin", "nadi_diag", "nadi_bridge" };

/* ------------------------------------------------------------ clocks --- */
uint64_t rt_now_ns(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ull + (uint64_t)ts.tv_nsec;
}

double rt_wall_s(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    return ts.tv_sec + ts.tv_nsec * 1e-9;
}

/* ------------------------------------------------------- scheduling --- */
int rt_set_fifo(int prio)
{
    struct sched_param sp;
    memset(&sp, 0, sizeof sp);
#ifndef __QNX__
    int mx = sched_get_priority_max(SCHED_FIFO);
    if (prio > mx) prio = mx;
#endif
    sp.sched_priority = prio;
    return pthread_setschedparam(pthread_self(), SCHED_FIFO, &sp);
}

int rt_set_background(int prio)
{
#ifdef __QNX__
    return rt_set_fifo(prio > 0 ? prio : 10);
#else
    (void)prio;
    struct sched_param sp;
    memset(&sp, 0, sizeof sp);
    return pthread_setschedparam(pthread_self(), SCHED_OTHER, &sp);
#endif
}

int rt_set_sporadic(int prio, int low_prio, double budget_ms, double period_ms)
{
#if defined(__QNX__) && defined(SCHED_SPORADIC)
    struct sched_param sp;
    memset(&sp, 0, sizeof sp);
    sp.sched_priority = prio;
    sp.sched_ss_low_priority = low_prio;
    sp.sched_ss_max_repl = 8;
    sp.sched_ss_repl_period.tv_sec  = (time_t)(period_ms / 1000.0);
    sp.sched_ss_repl_period.tv_nsec = (long)(((uint64_t)(period_ms * 1e6)) % 1000000000ull);
    sp.sched_ss_init_budget.tv_sec  = (time_t)(budget_ms / 1000.0);
    sp.sched_ss_init_budget.tv_nsec = (long)(((uint64_t)(budget_ms * 1e6)) % 1000000000ull);
    return pthread_setschedparam(pthread_self(), SCHED_SPORADIC, &sp);
#else
    (void)prio; (void)low_prio; (void)budget_ms; (void)period_ms;
    /* Linux has no sporadic server: run as a normal time-shared thread. */
    return rt_set_background(0);
#endif
}

int rt_current_policy(int *prio)
{
    struct sched_param sp;
    int pol = 0;
    pthread_getschedparam(pthread_self(), &pol, &sp);
    if (prio) *prio = sp.sched_priority;
    return pol;
}

#ifdef __QNX__
/* NADI_NO_KEV=1 in the environment turns the System Profiler events off */
static int kev_on(void)
{
    static int on = -1;
    if (on < 0) on = getenv("NADI_NO_KEV") == NULL;
    return on;
}
#endif

/* ------------------------------------------------------------ logging --- */
static char g_log_name[32] = "nadi";
#ifdef __QNX__
static slog2_buffer_t g_slog;
static int g_slog_ok;
#endif

void rt_log_open(const char *name)
{
    snprintf(g_log_name, sizeof g_log_name, "%s", name);
#ifdef __QNX__
    slog2_buffer_set_config_t cfg;
    memset(&cfg, 0, sizeof cfg);
    cfg.num_buffers = 1;
    cfg.buffer_set_name = g_log_name;
    cfg.verbosity_level = SLOG2_INFO;
    cfg.buffer_config[0].buffer_name = "events";
    cfg.buffer_config[0].num_pages = 4;
    g_slog_ok = slog2_register(&cfg, &g_slog, 0) == 0;
#endif
}

void rt_log(int warn, const char *fmt, ...)
{
    char msg[256];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof msg, fmt, ap);
    va_end(ap);
    FILE *f = warn ? stderr : stdout;
#ifdef __QNX__
    /* the same line as a System Profiler user event, so a kernel trace
       shows WHY the timeline changed, not only that it did */
    if (kev_on()) (void)TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, KEV_LOG, msg);
#endif
    fprintf(f, "%s: %s\n", g_log_name, msg);
    fflush(f);
#ifdef __QNX__
    if (g_slog_ok) slog2c(g_slog, 0, warn ? SLOG2_WARNING : SLOG2_INFO, msg);
#endif
}

/* ------------------------------------------------------------- CPUs --- */
int rt_cpu_count(void)
{
#ifdef __QNX__
    return _syspage_ptr->num_cpu;
#else
    long n = sysconf(_SC_NPROCESSORS_ONLN);
    return n > 0 ? (int)n : 1;
#endif
}

int rt_cpu_now(void)
{
#ifdef __QNX__
    return (int)SchedGetCpuNum();
#else
    int c = sched_getcpu();
    return c < 0 ? 0 : c;
#endif
}

int rt_secpol_active(void)
{
#ifdef __QNX__
    return secpol_type_id() != 0 ? 1 : 0;
#else
    return 0;
#endif
}

void rt_kev(int code, int a, int b)
{
#ifdef __QNX__
    if (kev_on()) (void)TraceEvent(_NTO_TRACE_INSERTSUSEREVENT, code, a, b);
#else
    (void)code; (void)a; (void)b;
#endif
}

extern char **environ;

int rt_spawn(const char *path, char *const argv[], uint64_t runmask, const char *sectype, int prio)
{
    posix_spawnattr_t attr;
    posix_spawnattr_init(&attr);
    int pol = rt_current_policy(NULL);
    if (prio > 0 && (pol == SCHED_FIFO || pol == SCHED_RR)) {
        struct sched_param sp;
        memset(&sp, 0, sizeof sp);
        sp.sched_priority = prio;
        posix_spawnattr_setschedparam(&attr, &sp);
        posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSCHEDPARAM);
    }
#ifdef __QNX__
    if (runmask) {
        /* processor affinity is decided at spawn time, before the child runs
           a single instruction: it can never be scheduled on another CPU */
        pthread_spawnattr_setrunmask_np(&attr, runmask);
        uint32_t xf = 0;
        posix_spawnattr_getxflags(&attr, &xf);
        posix_spawnattr_setxflags(&attr, xf | POSIX_SPAWN_EXPLICIT_CPU);
    }
    /* Last, because it ORs its own flag into the xflags. Does nothing when no
       security policy is loaded, so the same binary runs on both images. */
    if (sectype) secpol_posix_spawnattr_settypeid(NULL, &attr, sectype, SECPOL_TYPE_NAME);
#else
    (void)runmask; (void)sectype;
#endif
    pid_t pid;
    int rc = posix_spawn(&pid, path, NULL, &attr, argv, environ);
    posix_spawnattr_destroy(&attr);
#ifndef __QNX__
    if (rc == 0 && runmask) {
        cpu_set_t cs; CPU_ZERO(&cs);
        for (int i = 0; i < 64; i++) if (runmask & (1ull << i)) CPU_SET(i, &cs);
        (void)sched_setaffinity(pid, sizeof cs, &cs);
    }
#endif
    if (rc != 0) { errno = rc; return -1; }
    return pid;
}

int rt_current_prio(void)
{
#ifdef __QNX__
    /* sched_curpriority is what the thread runs at right now: under
       SCHED_SPORADIC it falls to the low priority when the budget is spent. */
    struct sched_param sp;
    int pol = 0;
    pthread_getschedparam(pthread_self(), &pol, &sp);
    return sp.sched_curpriority;
#else
    int p = 0;
    rt_current_policy(&p);
    return p;
#endif
}

const char *rt_policy_name(int p)
{
    if (p == SCHED_FIFO) return "SCHED_FIFO";
    if (p == SCHED_RR) return "SCHED_RR";
#ifdef SCHED_SPORADIC
    if (p == SCHED_SPORADIC) return "SCHED_SPORADIC";
#endif
    return "SCHED_OTHER";
}

void rt_lock_memory(void)
{
    /* no page faults in the control path; ignore failure (needs ability) */
    (void)mlockall(MCL_CURRENT | MCL_FUTURE);
}

void rt_drop_abilities(void)
{
#ifdef __QNX__
    /* After start-up this process may no longer change scheduling
     * priorities or attach new paths, and the restriction is locked so it
     * cannot be undone, even by root. */
    procmgr_ability(0,
        PROCMGR_ADN_ROOT | PROCMGR_ADN_NONROOT | PROCMGR_AOP_DENY | PROCMGR_AOP_LOCK | PROCMGR_AID_PRIORITY,
        PROCMGR_ADN_ROOT | PROCMGR_ADN_NONROOT | PROCMGR_AOP_DENY | PROCMGR_AOP_LOCK | PROCMGR_AID_PATHSPACE,
        PROCMGR_AID_EOL);
#endif
}

/* ------------------------------------------------------------- timer --- */
struct rt_timer {
    uint64_t period_ns;
    uint64_t next_ns;
#ifdef __QNX__
    int chid, coid;
    timer_t tid;
#endif
    int kind;
};

#define PULSE_CODE_TICK (_PULSE_CODE_MINAVAIL + 1)

struct rt_timer *rt_timer_start(uint64_t period_ns, int pulse_prio)
{
    struct rt_timer *t = calloc(1, sizeof *t);
    if (!t) return NULL;
    t->period_ns = period_ns;
    t->next_ns = rt_now_ns() + period_ns;
#ifdef __QNX__
    /* _NTO_CHF_FIXED_PRIORITY: a queued timer pulse must not raise the receiving
       thread's priority. Without it, the diagnosis timer's priority-20 pulses
       boosted a CPU-hogging diag thread back to 20 after its sporadic budget ran
       out, defeating the budget. The scheduler trace made this visible. */
    t->chid = ChannelCreate(_NTO_CHF_FIXED_PRIORITY);
    t->coid = ConnectAttach(0, 0, t->chid, _NTO_SIDE_CHANNEL, 0);
    if (t->chid >= 0 && t->coid >= 0) {
        struct sigevent ev;
        SIGEV_PULSE_INIT(&ev, t->coid, pulse_prio, PULSE_CODE_TICK, 0);
        if (timer_create(CLOCK_MONOTONIC, &ev, &t->tid) == 0) {
            struct itimerspec its;
            its.it_value.tv_sec = its.it_interval.tv_sec = (time_t)(period_ns / 1000000000ull);
            its.it_value.tv_nsec = its.it_interval.tv_nsec = (long)(period_ns % 1000000000ull);
            if (timer_settime(t->tid, 0, &its, NULL) == 0) t->kind = 1;
        }
    }
#else
    (void)pulse_prio;
#endif
    return t;
}

int rt_timer_wait(struct rt_timer *t)
{
#ifdef __QNX__
    if (t->kind == 1) {
        struct _pulse p;
        for (;;) {
            if (MsgReceivePulse(t->chid, &p, sizeof p, NULL) == -1) return -1;
            if (p.code == PULSE_CODE_TICK) return 0;
        }
    }
#endif
    struct timespec ts;
    ts.tv_sec = (time_t)(t->next_ns / 1000000000ull);
    ts.tv_nsec = (long)(t->next_ns % 1000000000ull);
    while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &ts, NULL) == EINTR) {}
    t->next_ns += t->period_ns;
    uint64_t now = rt_now_ns();
    if (t->next_ns < now) t->next_ns = now + t->period_ns;   /* overrun: resync */
    return 0;
}

int rt_timer_kind(const struct rt_timer *t) { return t ? t->kind : 0; }

/* ---------------------------------------------------- shared memory --- */
struct nadi_shm *nadi_shm_open(int create)
{
    int fd = shm_open(NADI_SHM_NAME, create ? (O_RDWR | O_CREAT) : O_RDWR, 0666);
    if (fd < 0) return NULL;
    if (create && ftruncate(fd, sizeof(struct nadi_shm)) != 0) { close(fd); return NULL; }
    void *p = mmap(NULL, sizeof(struct nadi_shm), PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (p == MAP_FAILED) return NULL;
    struct nadi_shm *s = p;
    if (create) {
        memset(s, 0, sizeof *s);
        s->version = NADI_SHM_VERSION;
        __atomic_store_n(&s->magic, NADI_SHM_MAGIC, __ATOMIC_RELEASE);
    } else if (s->magic != NADI_SHM_MAGIC || s->version != NADI_SHM_VERSION) {
        munmap(p, sizeof *s);
        return NULL;
    }
    return s;
}

void nadi_shm_unlink(void) { shm_unlink(NADI_SHM_NAME); }

/* -------------------------------------------- resource manager (QNX) --- */
#ifdef __QNX__
struct nadi_dev {
    iofunc_attr_t attr;          /* must be first: ocb->attr points here */
    rt_read_fn  rd;
    rt_write_fn wr;
    resmgr_connect_funcs_t cfuncs;
    resmgr_io_funcs_t      iofuncs;
    char path[64];
};

static int dev_read(resmgr_context_t *ctp, io_read_t *msg, RESMGR_OCB_T *ocb)
{
    int status = iofunc_read_verify(ctp, msg, ocb, NULL);
    if (status != EOK) return status;
    if ((msg->i.xtype & _IO_XTYPE_MASK) != _IO_XTYPE_NONE) return ENOSYS;

    struct nadi_dev *d = (struct nadi_dev *)ocb->attr;
    char buf[4096];
    int n = d->rd ? d->rd(buf, sizeof buf) : 0;
    if (n < 0) n = 0;
    off_t off = ocb->offset;
    int nbytes = 0;
    if (off < n) {
        nbytes = n - (int)off;
        if ((size_t)nbytes > _IO_READ_GET_NBYTES(msg)) nbytes = (int)_IO_READ_GET_NBYTES(msg);
    }
    if (nbytes > 0) {
        ocb->offset += nbytes;
        ocb->attr->flags |= IOFUNC_ATTR_ATIME;
    }
    /* reply straight from our buffer: it lives on this stack frame */
    MsgReply(ctp->rcvid, nbytes, buf + off, nbytes);
    return _RESMGR_NOREPLY;
}

static int dev_write(resmgr_context_t *ctp, io_write_t *msg, RESMGR_OCB_T *ocb)
{
    int status = iofunc_write_verify(ctp, msg, ocb, NULL);
    if (status != EOK) return status;
    if ((msg->i.xtype & _IO_XTYPE_MASK) != _IO_XTYPE_NONE) return ENOSYS;

    struct nadi_dev *d = (struct nadi_dev *)ocb->attr;
    size_t nbytes = _IO_WRITE_GET_NBYTES(msg);
    char buf[256];
    size_t n = nbytes < sizeof buf - 1 ? nbytes : sizeof buf - 1;
    if (resmgr_msgread(ctp, buf, n, sizeof msg->i) < 0) return errno;
    buf[n] = 0;
    if (d->wr) d->wr(buf, n);
    _IO_SET_WRITE_NBYTES(ctp, nbytes);
    if (nbytes) ocb->attr->flags |= IOFUNC_ATTR_MTIME | IOFUNC_ATTR_CTIME;
    return _RESMGR_NPARTS(0);
}

static void *dev_thread(void *arg)
{
    dispatch_context_t *ctp = arg;
    for (;;) {
        ctp = dispatch_block(ctp);
        if (!ctp) continue;
        dispatch_handler(ctp);
    }
    return NULL;
}

int rt_dev_start(const char *path, int mode, rt_read_fn r, rt_write_fn w)
{
    struct nadi_dev *d = calloc(1, sizeof *d);
    if (!d) return -1;
    d->rd = r; d->wr = w;
    snprintf(d->path, sizeof d->path, "%s", path);
    iofunc_func_init(_RESMGR_CONNECT_NFUNCS, &d->cfuncs, _RESMGR_IO_NFUNCS, &d->iofuncs);
    d->iofuncs.read = dev_read;
    d->iofuncs.write = dev_write;
    iofunc_attr_init(&d->attr, S_IFNAM | (mode & 0777), NULL, NULL);

    /* Attach the path now, in the caller, so it is in place before the
     * caller drops its PATHSPACE ability with rt_drop_abilities(). */
    dispatch_t *dpp = dispatch_create();
    if (!dpp) { perror("dispatch_create"); return -1; }
    resmgr_attr_t rattr;
    memset(&rattr, 0, sizeof rattr);
    rattr.nparts_max = 1;
    rattr.msg_max_size = 2048;
    if (resmgr_attach(dpp, &rattr, d->path, _FTYPE_ANY, 0,
                      &d->cfuncs, &d->iofuncs, &d->attr) == -1) {
        fprintf(stderr, "resmgr_attach %s: %s (run as root)\n", d->path, strerror(errno));
        return -1;
    }
    dispatch_context_t *ctp = dispatch_context_alloc(dpp);
    pthread_t th;
    /* The handler thread runs at whatever priority the CLIENT sends with:
     * QNX message passing inherits the sender's priority, so a low-priority
     * `cat /dev/nadi/health` never borrows the twin's priority. */
    return pthread_create(&th, NULL, dev_thread, ctp) == 0 ? 0 : -1;
}
#else
int rt_dev_start(const char *path, int mode, rt_read_fn r, rt_write_fn w)
{
    (void)path; (void)mode; (void)r; (void)w;
    return -1;   /* not on this OS: use nadi_ctl instead */
}
#endif
