/*
 * hog.c - a CPU-hungry task held to a CPU budget by SCHED_SPORADIC.
 *
 *   hog [-f] [-s seconds]
 *
 * Runs at priority 20 for at most 20 ms in every 100 ms; once the budget is
 * spent the kernel drops it to priority 5 until the budget is replenished.
 * Like a real worker, it also has a 4 Hz timer pulse on its own channel.
 * While it spins it samples the priority it is actually running at and
 * reports how its CPU time splits between priority 20 and priority 5.
 *
 *   -f   create the channel with _NTO_CHF_FIXED_PRIORITY
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <time.h>
#include <pthread.h>
#include <sched.h>
#include <sys/neutrino.h>
#include <sys/siginfo.h>

#define CODE_TICK (_PULSE_CODE_MINAVAIL + 1)

static long long now_ns(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1000000000LL + ts.tv_nsec;
}

static int cur_prio(void)
{
    struct sched_param sp;
    int pol;
    pthread_getschedparam(pthread_self(), &pol, &sp);
    return sp.sched_curpriority;      /* what the thread runs at right now */
}

int main(int argc, char **argv)
{
    int fixed = 0, secs = 10, opt;
    while ((opt = getopt(argc, argv, "fs:")) != -1) {
        if (opt == 'f') fixed = 1;
        else if (opt == 's') secs = atoi(optarg);
    }

    /* the sporadic server: priority 20, budget 20 ms per 100 ms, then 5 */
    struct sched_param sp;
    memset(&sp, 0, sizeof sp);
    sp.sched_priority = 20;
    sp.sched_ss_low_priority = 5;
    sp.sched_ss_max_repl = 8;
    sp.sched_ss_repl_period.tv_nsec = 100000000;     /* 100 ms */
    sp.sched_ss_init_budget.tv_nsec = 20000000;      /*  20 ms */
    int rc = pthread_setschedparam(pthread_self(), SCHED_SPORADIC, &sp);
    if (rc != EOK) { fprintf(stderr, "SCHED_SPORADIC: %s\n", strerror(rc)); return 1; }

    /* a 4 Hz timer pulse at priority 20, on the task's own channel */
    int chid = ChannelCreate(fixed ? _NTO_CHF_FIXED_PRIORITY : 0);
    int coid = ConnectAttach(0, 0, chid, _NTO_SIDE_CHANNEL, 0);
    struct sigevent ev;
    SIGEV_PULSE_INIT(&ev, coid, 20, CODE_TICK, 0);
    timer_t tid;
    timer_create(CLOCK_MONOTONIC, &ev, &tid);
    struct itimerspec its = { .it_value = { 0, 250000000 }, .it_interval = { 0, 250000000 } };
    timer_settime(tid, 0, &its, NULL);

    struct _pulse p;
    MsgReceivePulse(chid, &p, sizeof p, NULL);        /* first tick: start work */
    printf("hog: channel %s, spinning for %d s\n", fixed ? "_NTO_CHF_FIXED_PRIORITY" : "default", secs);
    fflush(stdout);

    /* spin, and account each slice of CPU time to the priority it ran at */
    long long end = now_ns() + secs * 1000000000LL, t0 = now_ns();
    long long at_hi = 0, at_lo = 0;
    volatile double x = 1.0;
    while (now_ns() < end) {
        x = x * 1.0000001 + 1e-9;
        long long t = now_ns();
        if (t - t0 > 1000000) {                       /* about every 1 ms */
            if (cur_prio() >= 20) at_hi += t - t0; else at_lo += t - t0;
            t0 = t;
        }
    }
    double tot = (double)(at_hi + at_lo);
    printf("hog: ran %.0f%% of its time at priority 20 and %.0f%% at priority 5 (budget: 20%%)\n",
           100.0 * at_hi / tot, 100.0 * at_lo / tot);
    return 0;
}
