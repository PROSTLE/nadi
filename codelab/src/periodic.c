/*
 * periodic.c - a 10 ms periodic task on QNX, driven by a kernel timer pulse.
 *
 *   periodic [-p priority] [-s seconds]
 *
 * Prints, every second, the shortest, average and longest period it saw.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <time.h>
#include <pthread.h>
#include <sys/neutrino.h>
#include <sys/siginfo.h>

#define PERIOD_NS   10000000L          /* 10 ms */
#define CODE_TICK   (_PULSE_CODE_MINAVAIL + 1)

static long long now_ns(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec * 1000000000LL + ts.tv_nsec;
}

int main(int argc, char **argv)
{
    int prio = 60, secs = 10, opt;
    while ((opt = getopt(argc, argv, "p:s:")) != -1) {
        if (opt == 'p') prio = atoi(optarg);
        else if (opt == 's') secs = atoi(optarg);
    }

    /* 1. run as a real-time thread */
    struct sched_param sp = { .sched_priority = prio };
    int rc = pthread_setschedparam(pthread_self(), SCHED_FIFO, &sp);
    if (rc != EOK) { fprintf(stderr, "SCHED_FIFO %d: %s\n", prio, strerror(rc)); return 1; }

    /* 2. a private channel, and a connection to it */
    int chid = ChannelCreate(_NTO_CHF_FIXED_PRIORITY);
    int coid = ConnectAttach(0, 0, chid, _NTO_SIDE_CHANNEL, 0);

    /* 3. a timer that sends a pulse to that channel every 10 ms */
    struct sigevent ev;
    SIGEV_PULSE_INIT(&ev, coid, prio, CODE_TICK, 0);
    timer_t tid;
    timer_create(CLOCK_MONOTONIC, &ev, &tid);
    struct itimerspec its = { .it_value = { 0, PERIOD_NS }, .it_interval = { 0, PERIOD_NS } };
    timer_settime(tid, 0, &its, NULL);

    /* 4. the loop: block until the pulse, do the work, repeat */
    long long prev = 0, t_report = now_ns();
    double mn = 1e18, mx = 0, sum = 0;
    int n = 0, reports = 0;
    struct _pulse p;
    while (reports < secs) {
        if (MsgReceivePulse(chid, &p, sizeof p, NULL) == -1) { perror("MsgReceivePulse"); return 1; }
        if (p.code != CODE_TICK) continue;
        long long t = now_ns();
        if (prev) {
            double d = (t - prev) / 1000.0;          /* microseconds */
            if (d < mn) mn = d;
            if (d > mx) mx = d;
            sum += d; n++;
        }
        prev = t;
        /* ... the periodic work goes here ... */
        if (t - t_report >= 1000000000LL) {
            printf("period us: min %8.1f  avg %8.1f  max %8.1f  (n=%d, cpu %u)\n",
                   mn, sum / n, mx, n, SchedGetCpuNum());
            fflush(stdout);
            mn = 1e18; mx = 0; sum = 0; n = 0;
            t_report = t;
            reports++;
        }
    }
    return 0;
}
