id: qnx-sporadic-budget-trace
title: Keep a CPU Hog Inside Its Budget on QNX 8.0, and Prove It with the Kernel Trace
summary: Build a 10 ms timer-pulse loop and a CPU-hungry task held to a SCHED_SPORADIC budget, then use tracelogger to find and fix a priority bug that silently defeats the budget.
categories: Real-Time & Scheduling, Getting Started
tags: intermediate
platforms: QEMU, Windows (WSL)
published: 2026-12-10
featured: false
status: published
authors: Harshit Aryan
feedback_link: https://github.com/qnx/codelabs/issues

# Keep a CPU Hog Inside Its Budget on QNX 8.0, and Prove It with the Kernel Trace

## Overview
Duration: 2:00

Real-time systems usually mix two kinds of work: a short periodic task that must never be late (a control loop) and a heavier task that must never take over the CPU (logging, diagnostics, a machine-learning model). QNX gives you the tools for both: kernel timers that deliver **pulses**, and the **SCHED_SPORADIC** scheduling policy, which gives a thread a CPU budget per period and drops its priority when the budget is spent.

In this codelab you build both tasks, measure them, and then use the QNX **kernel event trace** (`tracelogger` and `traceprinter`) to find out why the budget doesn't hold when you first try it. The fix is one flag, and the trace proves it works.

This codelab comes from a real project: the bug it shows was found this way in [Nadi](https://github.com/PROSTLE/nadi), an engine-health monitor for drones that runs on QNX 8.0.

### What you'll learn

- How to run a periodic task from a timer pulse with `MsgReceivePulse()`
- How to cap a task's CPU use with `SCHED_SPORADIC`
- How to capture a kernel event trace and measure CPU time per priority from it
- Why a pending pulse can raise a thread's priority, and how `_NTO_CHF_FIXED_PRIORITY` stops it

### What you'll need

- A Windows 11 PC with WSL 2 and Ubuntu 24.04 (a native Ubuntu 22.04 or 24.04 host also works)
- QNX SDP 8.0, installed with the QNX Software Center under a free [QNX Everywhere](https://www.qnx.com/products/everywhere/) non-commercial licence
- About 45 minutes

No hardware is needed: everything runs in a QNX 8.0 virtual machine on QEMU.

## Boot a QNX 8.0 virtual machine
Duration: 10:00

The QNX SDP includes `mkqnximage`, which builds and boots a ready-made QNX 8.0 image in QEMU.

1. In Ubuntu (WSL), install QEMU and a few helpers:

    ```bash
    sudo apt update
    sudo apt install -y qemu-system-x86 bridge-utils net-tools dnsmasq sshpass python3
    ```

2. Load the QNX environment. Adjust the path if you installed the SDP elsewhere:

    ```bash
    source ~/qnx800/qnxsdp-env.sh
    ```

3. Create the virtual machine in a new folder:

    ```bash
    mkdir -p ~/qnx-vm && cd ~/qnx-vm
    mkqnximage --type=qemu --arch=x86_64
    ```

4. Give the VM a network. QEMU's networking helper expects a bridge called `br0` with a DHCP server. On WSL, start `dnsmasq` with its DNS part switched off (`--port=0`), because port 53 is already used by WSL:

    ```bash
    HELPER=$(qemu-system-x86_64 --help | grep qemu-bridge-helper | head -n 1 | sed 's/.*default=\([^)]*\)).*/\1/')
    CONF=$(strings "$HELPER" | grep /bridge.conf | head -1)
    sudo bash "$QNX_HOST/../../common/mkqnximage/qemu/net.sh" "$HELPER" "$CONF" nat
    sudo dnsmasq --port=0 --interface=br0 --bind-interfaces \
        --dhcp-range=172.31.1.2,172.31.1.254 --dhcp-leasefile=/tmp/qnx-dnsmasq.leases
    ```

    Repeat this step after every WSL restart.

5. Boot the VM in the background and get its address:

    ```bash
    mkqnximage --run=-h
    mkqnximage --getip
    ```

6. Log in. On this development image the demo users have a password equal to the user name (`root`/`root`), which is fine for a lab VM and nothing else:

    ```bash
    ssh root@<ip-address>
    uname -a
    ```

    You should see `QNX ... 8.0.0 ... x86_64`.

Positive
: If `mkqnximage --getip` prints nothing, wait 20 seconds and try again: the VM is still booting.

## A 10 ms periodic task driven by a timer pulse
Duration: 8:00

On QNX the usual way to run something periodically is not `sleep()` but a kernel **timer** that sends a **pulse** (a tiny, non-blocking message) to a channel the task owns. The task blocks in `MsgReceivePulse()` and wakes exactly when the pulse arrives.

Create a folder for the code on the host:

```bash
mkdir -p ~/rt-lab && cd ~/rt-lab
```

Save this as `periodic.c`:

```c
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
```

Three QNX calls do the work: `ChannelCreate()` makes a channel only this process can receive on, `SIGEV_PULSE_INIT()` describes the pulse the timer sends (with the priority it is delivered at), and `MsgReceivePulse()` blocks until a pulse arrives. Ignore the `_NTO_CHF_FIXED_PRIORITY` flag for now: it is the subject of the rest of this codelab.

Build it with the QNX compiler and copy it to the VM:

```bash
qcc -Vgcc_ntox86_64 -O2 -Wall -o periodic periodic.c
scp periodic root@<ip-address>:/tmp/
```

Run it on the VM for five seconds:

```bash
ssh root@<ip-address> /tmp/periodic -s 5
```

```console
period us: min   8896.4  avg  10004.1  max  11287.0  (n=99, cpu 1)
period us: min   8734.3  avg  10001.5  max  11162.1  (n=101, cpu 1)
period us: min   8958.4  avg   9996.9  max  11157.0  (n=101, cpu 1)
period us: min   9090.1  avg  10003.0  max  11074.5  (n=100, cpu 1)
period us: min   9038.8  avg   9997.9  max  10822.0  (n=101, cpu 1)
```

The average is 10 ms to within a few microseconds and no period is lost.

Negative
: The ±1 ms spread is the virtual machine's timer, not QNX: the VM's clock interrupts are delivered by a Windows host that is busy with other things. On real hardware the same program shows a few microseconds. Compare relative changes in a VM, not absolute jitter.

## A CPU budget with SCHED_SPORADIC
Duration: 8:00

Now the heavy task. `SCHED_SPORADIC` gives a thread a normal priority, a **budget** of CPU time and a **replenishment period**. While it has budget it runs at its normal priority. When the budget is spent, the kernel drops it to a low priority until the budget comes back. Here: priority 20 for at most 20 ms in every 100 ms, then priority 5.

Like most real workers, this one also has a 4 Hz timer pulse on its own channel (it would use it to start each batch of work). Save as `hog.c`:

```c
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
```

`sched_curpriority` is a QNX field of `struct sched_param` that holds the priority the thread is running at *right now*, so the program can watch its own budget run out.

Build, copy and run it, pinned to CPU 0 with the `on` utility so it always competes for the same CPU:

```bash
qcc -Vgcc_ntox86_64 -O2 -Wall -o hog hog.c
scp hog root@<ip-address>:/tmp/
ssh root@<ip-address> on -C 0 /tmp/hog -s 5
```

```console
hog: channel default, spinning for 5 s
hog: ran 96% of its time at priority 20 and 4% at priority 5 (budget: 20%)
```

That is not a budget. The thread was supposed to spend 20% of its time at priority 20, but it spent 96% there. A task like this would block everything below priority 20 on its CPU almost all the time.

## Look inside with the kernel event trace
Duration: 10:00

QNX ships an **instrumented kernel**: it can record every scheduling decision, message and interrupt into a trace. `tracelogger` captures the trace on the target, `traceprinter` turns it into text on the host, and the System Profiler in the QNX Momentics IDE can open the same `.kev` file graphically.

Start the hog in the background on the VM, wait for it to begin spinning, and record two seconds of kernel events. `-w` records wide events (more detail); `-F1` leaves out the kernel-call class, which would fill the buffers with the hog's own calls:

```bash
ssh root@<ip-address> 'on -C 0 /tmp/hog -s 6 > /dev/null & sleep 2; tracelogger -w -F1 -s 2 -f /tmp/hog.kev; wait'
scp root@<ip-address>:/tmp/hog.kev .
traceprinter -n -f hog.kev -o hog.txt
```

Each line of `hog.txt` is one kernel event. For example, every time a thread starts running on a CPU you get a `THRUNNING` event that includes the priority it runs at:

```console
t:0xa376d64b98d2 CPU:01 THREAD          :THRUNNING          pid:6127641 tid:1 priority:60 policy:1
```

Adding up the time between consecutive `THRUNNING` events on each CPU tells you how much CPU time each thread got, and at which priority. Save this small script as `prio_share.py`:

```python
import re, sys
from collections import defaultdict

text, name = sys.argv[1], sys.argv[2]
ev = re.compile(r"^t:0x([0-9a-f]+)\s+CPU:(\d+)\s+(\S+)\s*:(\S+)\s*(.*)$")
kv = re.compile(r"(\w+):(\S+)")
pids, running, share = set(), {}, defaultdict(int)
pulses = 0
for line in open(text, errors="replace"):
    m = ev.match(line)
    if not m:
        continue
    t, cpu, cls, what, rest = int(m[1], 16), int(m[2]), m[3], m[4], m[5]
    a = dict(kv.findall(rest))
    if cls == "PROCESS" and what == "PROCCREATE_NAME" and a.get("name", "").endswith("/" + name):
        pids.add(int(a["pid"]))
    if cls == "THREAD" and what == "THRUNNING":
        prev = running.get(cpu)
        if prev and prev[1] in pids:
            share[prev[2]] += t - prev[0]
        running[cpu] = (t, int(a["pid"]), int(a["priority"]))
    if cls == "COMM" and what == "SND_PULSE_EXE" and int(a.get("pid", -1)) in pids:
        pulses += 1
total = sum(share.values())
print(f"{name}: CPU time by priority")
for prio, cyc in sorted(share.items(), reverse=True):
    print(f"  priority {prio:3d}: {100 * cyc / total:5.1f}%")
print(f"timer pulses delivered to {name}: {pulses}")
```

```bash
python3 prio_share.py hog.txt hog
```

```console
hog: CPU time by priority
  priority  20: 100.0%
timer pulses delivered to hog: 8
```

The kernel confirms it: in these two seconds the hog never dropped to priority 5. And it received eight timer pulses, one every 250 ms, while it was busy spinning and not waiting for them.

That is the clue. In QNX, a message or pulse carries a priority, and a thread that receives on a channel **inherits the priority of what is waiting for it**. That is normally what you want for a server: it prevents priority inversion. Here it works against you: every 250 ms the timer queues a priority-20 pulse on the hog's channel, the kernel raises the hog back to 20 for it, and the sporadic budget never gets a chance to hold the thread down.

## Fix it with _NTO_CHF_FIXED_PRIORITY
Duration: 5:00

A channel created with `_NTO_CHF_FIXED_PRIORITY` turns that inheritance off: receiving a message or pulse never changes the receiving thread's priority. That is exactly right for a channel that only receives its own timer pulses.

`hog.c` already has the switch: `-f` creates the channel with the flag. Run it again:

```bash
ssh root@<ip-address> on -C 0 /tmp/hog -f -s 5
```

```console
hog: channel _NTO_CHF_FIXED_PRIORITY, spinning for 5 s
hog: ran 22% of its time at priority 20 and 78% at priority 5 (budget: 20%)
```

And check it with the kernel trace, exactly as before:

```bash
ssh root@<ip-address> 'on -C 0 /tmp/hog -f -s 6 > /dev/null & sleep 2; tracelogger -w -F1 -s 2 -f /tmp/hog.kev; wait'
scp root@<ip-address>:/tmp/hog.kev hog_fixed.kev
traceprinter -n -f hog_fixed.kev -o hog_fixed.txt
python3 prio_share.py hog_fixed.txt hog
```

```console
hog: CPU time by priority
  priority  20:  21.4%
  priority   5:  78.6%
timer pulses delivered to hog: 8
```

Same eight pulses, and now the budget holds: about 20 ms in every 100 ms at priority 20 (the small excess is the time it takes the kernel to notice the budget is spent).

This is also why `periodic.c` created its channel with the flag. Its pulses come from its own timer at its own priority, so it never needs to inherit anything.

## Put the two tasks on one CPU
Duration: 5:00

Now run the periodic task while the fixed hog spins on the **same** CPU:

```bash
ssh root@<ip-address> 'on -C 0 /tmp/hog -f -s 8 > /dev/null & sleep 1; on -C 0 /tmp/periodic -s 5; wait'
```

```console
period us: min   4029.8  avg  10000.8  max  16005.3  (n=99, cpu 0)
period us: min   8671.3  avg  10000.3  max  11264.9  (n=101, cpu 0)
period us: min   9343.4  avg  10000.1  max  10700.0  (n=101, cpu 0)
period us: min   7714.7  avg  10000.1  max  12465.0  (n=100, cpu 0)
period us: min   9339.1  avg   9999.2  max  10835.3  (n=101, cpu 0)
```

The periodic task, at priority 60, still gets every one of its 100 periods per second while a busy loop runs on its CPU. Apart from the first second, when both programs are starting, the spread is the same as when it ran alone: the VM's timer, not the hog.

Positive
: A good next step is processor affinity. With `on -C 1` (or `pthread_spawnattr_setrunmask_np()` in code) you can give the periodic task a CPU of its own. In the project this codelab comes from, doing that cut the median time from "ready" to "running" in the kernel trace from 104 µs to 18 µs in the same VM.

## Summary and next steps
Duration: 2:00

You built a periodic task driven by a kernel timer pulse, a CPU-hungry task with a `SCHED_SPORADIC` budget, and you used the kernel event trace to find out why the budget did not hold.

### What you learned

- `timer_create()` with `SIGEV_PULSE_INIT()` and `MsgReceivePulse()` give you a periodic task without polling or `sleep()`.
- `SCHED_SPORADIC` caps how much CPU a thread can take at its normal priority; `sched_curpriority` shows the priority it runs at right now.
- A thread that receives on a channel inherits the priority of the pulses and messages waiting for it. A queued timer pulse can therefore lift a thread back above its budget.
- `_NTO_CHF_FIXED_PRIORITY` turns that off for channels that don't need it.
- `tracelogger` and `traceprinter` let you check a timing claim against the kernel's own record, from the command line.

### Next steps

- Open the `.kev` files in the System Profiler of the QNX Momentics IDE to see the same events on a timeline.
- Read about [sporadic scheduling](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.sys_arch/topic/kernel_Sporadic_scheduling.html) in the QNX OS System Architecture guide (also in the SDP's offline help, under the Microkernel chapter), and about `ChannelCreate()` flags in the C Library Reference.
- See the complete project that this codelab was taken from: [Nadi on GitHub](https://github.com/PROSTLE/nadi).
