# Devpost submission text (draft)

Paste section by section into the Devpost form. Replace `<video>` and check every link
after the repository is public.

**Project name:** Nadi

**Tagline (max 200 characters):** An onboard physics twin for drone piston engines on QNX 8.0: it names a failing part minutes before any redline, and QNX keeps it running when everything around it fails.

**Category:** Robotics & Medical

**Bonus prizes:** Best Use of QNX-specific Technologies; Best Codelab/Tutorial (codelab URL below)

**Codelab URL:** `<link to the pull request or the published codelab>`

**Repository:** https://github.com/PROSTLE/nadi · **Live demo (recorded on QNX, no install):** https://prostle.github.io/nadi/ · **Video:** `<video>`

---

## Inspiration

Long-endurance drones such as the IAI Heron, which India flies, and the MQ-1 Predator run on the same turbocharged Rotax 914 class piston engine. US Air Force accident reports describe Predators lost to a clogged oil filter, a failed turbocharger bearing, a coolant leak and a faulty manifold-pressure sensor. In one loss the engine was failing for 15 minutes while every reading stayed within normal limits. Fixed redlines only see a failure once it is far along. We wanted something on board that knows what the engine *should* be doing right now, and notices when it isn't.

## What it does

A physics model of the engine (the "twin") runs on board every 10 ms, fed with the same throttle, altitude, airspeed and outside temperature as the real engine. During the first 7 minutes it calibrates itself to this particular engine. After that it compares its prediction with the eight sensors and a CUSUM detector raises an alert when they disagree. A small classifier (compiled into C, no ML runtime) names the fault from the shape of the disagreement, and a trend fit estimates the time until a limit is reached.

In 1,000 simulated missions it detected all 875 injected faults, named every one correctly at the moment of the alert, and was first in 470 of the 471 missions where the redline also fired, by a median 5.1 minutes. Two fault types (turbo wear, induction leak) never trip a redline at all. On 500 healthy flights it raised 6 false alerts.

## How it uses QNX (files to look at)

Five processes, each in its own protected address space:

- **Timer pulses**: the twin is woken by a kernel timer pulse every 10 ms (`src/rt/rt.c`: `rt_timer_start`, `rt_timer_wait`), SCHED_FIFO 60, memory locked.
- **SCHED_SPORADIC**: the diagnosis process gets 20 ms of CPU per 100 ms at priority 20, then drops to 5 (`rt_set_sporadic`). We found with our own scheduler trace that queued timer pulses were lifting it back to 20 and defeating the budget, and fixed it with `_NTO_CHF_FIXED_PRIORITY`. That story is our codelab.
- **CPU runmask**: the twin gets a CPU of its own (`rt_spawn`, `pthread_spawnattr_setrunmask_np`). Kernel trace: wake-up latency median 18 µs pinned vs 104 µs unpinned.
- **Resource managers**: `cat /dev/nadi/health` reads the twin's verdict; `echo coolant_loss > /dev/nadi/fault` injects a fault (`rt_dev_start`).
- **Security policy**: on our hardened image every Nadi process runs as its own type, from a policy generated with `secpolgenerate` and then reviewed (`qnx/secpol/nadi.secpol`, `secpol_posix_spawnattr_settypeid`). Even root cannot start a program as the twin's type.
- **`procnto -P 21s`**: our escalation test showed that on a stock image the diagnosis could raise itself to priority 62 after dropping its priority ability (the unprivileged maximum is 63) and stall the sensor bus for 5 seconds. On the hardened image it is held at 20 and the sensor bus never waits more than 11 ms.
- **Kernel event trace**: every log line and cycle is also a `TraceEvent()` user event; `tracelogger` captures confirm the dashboard's numbers (diag at priority 20: 21.3 % by the kernel, 21.4 % by the dashboard).
- **Supervisor**: `posix_spawn` restarts on crash, a heartbeat watchdog kills and restarts a hung process. The twin's 10 ms beat never stops (chaos campaign in `results/campaign/`).
- **slog2** system log, and boot-time start from `post_startup.sh` on the hardened image.

## How we built it

C for everything on the target (portable core in `src/core`, QNX layer in `src/rt/rt.c`), built with `qcc` for QNX 8.0 x86_64 and run on a QNX 8.0 virtual machine made with `mkqnximage` under QEMU/KVM in WSL2. The same code builds on Linux for development and for the 1,000-mission test campaign. The classifier is trained with numpy on separate training missions. The ground-station dashboard is three.js with no build step, designed in Figma first, and reads everything from the target over HTTP and server-sent events.

## Challenges we ran into

- The sporadic budget that wasn't: 97 % of the hog's time was at priority 20 until the scheduler trace showed why.
- A claim in our own README that was wrong: dropping the priority ability did not stop a priority-62 escalation. We measured it, then fixed it with `procnto -P` and a security policy.
- A generated security policy learns everything that happened, including our attack: it had granted the diagnosis priority 62, so it had to be reviewed, not just compiled.
- Under the policy, the image lost its network a minute after boot. The serial console showed io-sock's USB module attaching and detaching in a loop; a health unit needs no USB, so the hardened image runs without it.

## Accomplishments that we're proud of

- Every timing and safety claim has a script that re-measures it on QNX and a results file in the repo.
- The physics twin beats learned models on the same detector: a neural network trained on 300 healthy flights false-alerted on 85 % of healthy test flights at the same threshold; the twin on none of them.
- A codelab that reproduces a real QNX scheduling bug and its fix in 45 minutes on a laptop.

## What we learned

How QNX priorities, pulses, sporadic servers, runmasks, abilities and security policies interact in practice, and that a kernel trace settles arguments that dashboards start.

## What's next

Real engine data from a Rotax-class engine on a test bench to calibrate the twin; the aarch64 build on a Raspberry Pi with a CAN interface in place of the simulated sensor bus.

## Built with

qnx, qnx-sdp-8.0, c, qcc, qemu, wsl, python, numpy, three.js, figma

## Honest limits

Simulation only (the plant shares the twin's physics with 3 % parameter spread and two unmodelled effects), a VM rather than flight hardware, and no certification.
