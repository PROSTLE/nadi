# Nadi

**An onboard engine physician for piston-engine drones, running on QNX 8.0.**

*Nadi* (Sanskrit: pulse). A physics twin of the engine runs on board, in step with
the real engine, every 10 ms. When the sensors start to disagree with the physics,
Nadi warns minutes before any gauge reaches its redline, names the fault, and
estimates how long until a limit is reached.

QNX Global Hackathon 2026 · Category: **Automotive & Mobility** (aerial mobility)

---

## The problem

Turbocharged piston engines of the Rotax 914 class power military drones such as
the MQ-1 Predator and the IAI Heron. Drones have been lost to slow, mechanical engine
failures: one Predator crashed after 18 hours in the air with a clogged oil filter,
another after a cracked crankshaft. Nobody on board noticed in time.

Engine monitors on these aircraft work like car dashboards: each value has a fixed
redline, and an alarm sounds when it is crossed. By then a slow failure is usually
far along. The information needed to see it earlier is already on the engine bus.
What is missing is something on board that knows what the engine *should* be doing
right now, at this altitude, throttle and airspeed.

## What Nadi does

```
 engine ECU / sensor bus                       QNX 8.0 target (Raspberry Pi 5 or QEMU)
 ----------------------    frames 100 Hz   +--------------------------------------------+
  nadi_engine  (bench)  ---- shared mem --> |  nadi_twin   SCHED_FIFO 60, timer pulse    |
  plant model + faults                      |   physics twin of the engine (nominal)     |
  /dev/nadi/fault  <-- echo "coolant_loss"  |   self-calibration -> residuals -> CUSUM   |
                                            |   /dev/nadi/health  (cat it)               |
                                            +--------------------------------------------+
                                            |  nadi_diag   SCHED_SPORADIC 20 ms/100 ms   |
                                            |   names the fault, time to limit           |
                                            +--------------------------------------------+
                                            |  nadi_bridge (lowest prio)  HTTP + SSE     |---> ground-station dashboard
                                            +--------------------------------------------+
                                            |  nadi_super  starts, watches, restarts     |
                                            +--------------------------------------------+
```

1. **Learn this engine.** During run-up, take-off and climb (the first 7 minutes),
   the twin fits a small correction to the particular engine it is bolted to:
   real engines differ from the nominal one by a few percent.
2. **Track it.** Every 10 ms the twin advances its own physics model with the same
   throttle, altitude, airspeed and outside temperature, and predicts all eight
   sensor channels. Residuals (measured minus predicted) are standardised and fed to
   a two-sided CUSUM detector per channel.
3. **Know when it is unsure.** Above the turbo's critical altitude the twin flags
   itself as less certain and widens its tolerance on boost-dependent channels,
   instead of raising false alarms.
4. **Name it.** A small classifier, trained offline on simulated missions and
   compiled into C (no ML runtime on target), reads the *direction* of the residual
   vector: a clogging oil filter pulls oil pressure down and oil temperature up; a
   drifting EGT probe moves one channel alone. It reports the fault and a
   time-to-limit estimate.

## Results (simulation, measured by `nadi_eval`)

350 test missions of 30 minutes, each with a different engine (±3 % on seven
parameters, plus physics the twin does not model: humidity and propeller
efficiency), noisy sensors, a random mission profile, and one random fault with
random onset and growth rate. Test seeds were never used for tuning or training.

| | |
|---|---|
| Faults detected by Nadi | **306 / 306** |
| Engine faults where Nadi warned before the redline | **165 / 165** where both fired |
| Lead over the redline alarm, median (p25 to p75) | **5 min 03 s** (3:13 to 7:03) |
| Engine faults the redline alarm never flagged during the flight | 98 (turbo wear 44, boost leak 44, wastegate 10) |
| Detection delay after the fault began, median | 76 s, at 11 % severity |
| Fault named correctly at the moment of alert | 306 / 306 |
| EGT sensor drift: redline raised a false *engine* alarm | 34 / 43; Nadi named it a sensor fault in 43 / 43 |
| False alerts, healthy missions (test set) | 0 / 44 |
| False alerts, healthy missions (validation set, 300 missions) | **4 / 300** (1.3 % per 30-min flight) |

Full per-run data: [`results/test_runs.csv`](results/test_runs.csv). Reproduce with `make eval`.

### On QNX 8.0 (measured, 7 Dec 2026)

Built with `qcc` (gcc 12.2, `-Vgcc_ntox86_64`) and run on a QNX 8.0.0 x86_64 virtual
machine made with `mkqnximage`, under QEMU with KVM on a Ryzen 5 5600H laptop
(Windows 11, WSL2). Full transcript: [`docs/qnx_selftest.txt`](docs/qnx_selftest.txt),
build log: [`docs/qnx_build_log.txt`](docs/qnx_build_log.txt).

| | |
|---|---|
| `pidin`: twin | `nadi_twin 60f` (SCHED_FIFO 60), woken by a QNX timer pulse |
| `pidin`: diagnosis | `nadi_diag 20s` (SCHED_SPORADIC, 20 ms per 100 ms) |
| Resource managers | `cat /dev/nadi/health`, `echo 'oil_filter_clog 90' > /dev/nadi/fault` both work |
| Oil-filter fault, 90 s ramp (demo speed) | Nadi alert at t=469 s, redline alarm at t=528 s: **59 s earlier**, fault named at 98 % confidence |
| Twin loop, ~3 min incl. CPU hog, crash and hang of `nadi_diag` | avg period 10.000 ms, max 17.09 ms, **2 late wake-ups (>15 ms) in 18,136 ticks**, both before the abuse began; none during it |
| `nadi_diag` crashed (SIGSEGV), then hung | restarted by `nadi_super` both times; the twin kept running and detection never stopped |

These are virtual-machine figures: the QNX guest shares the CPU with Windows, so the
two late wake-ups say more about the host than about QNX. On real hardware expect
tighter timing; the isolation result (abuse of `nadi_diag` leaves the twin untouched)
is the part a VM shows faithfully.

**Read these numbers honestly.** They come from a simulator in which the plant and the
twin share the same model structure, with differences in parameters and two
unmodelled effects. Faults are one at a time and grow smoothly. Real engines will have
more model-form error, so expect more false alarms and weaker classification until
the twin is calibrated against real engine data. The 100 % classification in
particular reflects distinct simulated signatures, not field accuracy.

## Where QNX is used (files to look at)

| QNX feature | What Nadi uses it for | Where |
|---|---|---|
| Timer → **pulse** → `MsgReceivePulse()` | the twin is activated by a kernel timer every 10 ms, not by sleeping | `src/rt/rt.c` `rt_timer_start`, `rt_timer_wait` |
| `SCHED_FIFO` + `mlockall` | the twin is the highest-priority work on the box | `src/rt/nadi_twin.c` `main` |
| **`SCHED_SPORADIC`** | diagnosis gets 20 ms of CPU per 100 ms, then drops to priority 5. QNX 8.0 has no adaptive partitioning scheduler; the sporadic server is how Nadi caps an untrusted workload | `src/rt/rt.c` `rt_set_sporadic`, `src/rt/nadi_diag.c` |
| **Resource managers** | `/dev/nadi/health` (read the twin's verdict with `cat`), `/dev/nadi/fault` (inject a fault with `echo`) | `src/rt/rt.c` `rt_dev_start`, `dev_read`, `dev_write` |
| Message-passing priority inheritance | a low-priority `cat /dev/nadi/health` is served at the reader's priority, never the twin's | `src/rt/rt.c` `rt_dev_start` |
| `procmgr_ability()` | after start-up the twin and diag lock themselves out of raising priority or attaching paths | `src/rt/rt.c` `rt_drop_abilities` |
| Microkernel process isolation | crash, hang or CPU-hog the diagnosis from the dashboard: the twin keeps its 10 ms cadence; `nadi_super` restarts the process (heartbeat watchdog for hangs) | `src/rt/nadi_super.c`, `src/rt/nadi_diag.c` |
| Security policy | per-process least-privilege types (template, see status in file) | `qnx/nadi.secpol` |
| Boot integration | health unit starts with the board | `qnx/post_startup.sh.snippet` |

The twin measures its own wake-up period every tick and publishes min/avg/max and a
histogram, so the timing claim is checked on the target rather than asserted.

## Build and run

### On Linux or WSL (development, no QNX needed)

```sh
make                 # builds build/
make eval            # 350-mission scoreboard
sudo scripts/run_local.sh     # starts everything; open http://localhost:8080/
```

Without `sudo` it still runs, without real-time priority. On Linux there is no
sporadic server and no resource managers; use `build/nadi_ctl` instead:

```sh
build/nadi_ctl status
build/nadi_ctl fault oil_filter_clog 90     # full severity after 90 s
build/nadi_ctl chaos crash                  # or hang, hog
```

### On QNX 8.0 in QEMU (free, the reference setup)

* QNX version: QNX SDP 8.0 (QNX Everywhere, free non-commercial licence)
* Toolchain: `qcc -Vgcc_ntox86_64`
* Target: QNX 8.0 x86_64 virtual machine created with `mkqnximage --type=qemu`,
  running under QEMU with KVM in WSL2 Ubuntu on Windows 11

```sh
# inside WSL2 Ubuntu, with QNX SDP 8.0 installed at ~/qnx800
sudo apt install build-essential qemu-system-x86 sshpass
qnx/qemu_demo.sh          # builds, boots the VM, deploys, starts Nadi
# open http://localhost:8080/ in the Windows browser
ssh root@<vm-ip>          # password: root (development image)
cat /dev/nadi/health
echo "coolant_loss 120" > /dev/nadi/fault
```

Timing figures from a VM are not real-hardware evidence: the guest shares the
host CPU with Windows. What the VM does show faithfully is isolation: crash, hang
or CPU-hog the diagnosis process and compare the twin's timing before and after.

### On a Raspberry Pi 4/5 (optional)

```sh
source ~/qnx800/qnxsdp-env.sh
qnx/deploy.sh <pi-ip>          # builds for aarch64le and copies to ~/nadi
# on the Pi:  cd ~/nadi && sudo ./bin/nadi_super -d web
```

### Retrain the classifier

```sh
make train     # flies 700 training missions (seeds >= 100000), retrains, rebuilds
```

## The ground-station dashboard

Open `http://localhost:8080/`. It is a three.js command centre with five views
(keys 1 to 5); every number, colour and motion in it comes from the live stream
that `nadi_bridge` serves from QNX shared memory.

| View | What it shows |
|---|---|
| 1 Command | The drone flying in 3D (altitude, speed, throttle and exhaust glow are live), health ring, likely cause, time to limit, eight sensor tiles (measured vs twin), fault injection, event log, flight timeline with "fault starts / Nadi alert / redline alarm" markers and the lead-time banner |
| 2 Engine | Procedural 3D model of a turbocharged flat-four: propeller, crank and turbo speeds, head and exhaust temperatures, oil, coolant, exhaust and fuel flows, sensor tags with twin values, suspect part highlighted in red. X-ray (pistons, rods, combustion flashes; a misfire skips cylinder 3), exploded view, click any part |
| 3 Twin | Each channel against its twin prediction with the ±3σ tolerance band and redline, plus a 3D residual surface of the last two minutes |
| 4 Learning | The diagnosis model: a 3D PCA view of the training samples with the engine's live residual pattern moving into a fault cloud, training curves, live class probabilities, confusion matrix, learned weights, and a 3D skyline of the 350 test missions |
| 5 QNX runtime | 3D process graph with message flow, twin-loop timing and jitter histogram, the process table with restarts, and the crash / hang / CPU-hog buttons |

**Guided demo:** press `D` (or the button). It walks through the whole story by
itself, injects an oil-filter fault, follows the alert across the views and runs
the chaos tests. `→` skips a step, `Esc` stops.

**Without a running Nadi** (for example a static web host), the page plays back
`web/data/replay.json`, a recorded flight. Record your own with the Rec button.
The previous single-page dashboard is kept at `/legacy.html`.

## Demo (what the video shows)

See [`docs/demo_script.md`](docs/demo_script.md).

## Repository layout

```
src/core/   engine model, flight scenarios, detector, diagnosis (portable C, no OS calls)
src/rt/     the onboard processes and the QNX platform layer (rt.c)
src/tools/  nadi_eval: the scoreboard
tools/      classifier training (numpy)
web/        ground-station dashboard (three.js r160 vendored, no build step, works offline)
qnx/        deploy script, boot snippet, security policy template
results/    test scoreboard and per-mission CSV
```

## Limitations and next steps

* Simulation only so far. Next: calibrate the twin against logged engine data from a
  Rotax-class engine and replay it through `nadi_engine`.
* `nadi_engine` stands in for the engine's sensor bus. On hardware it is replaced by a
  CAN driver reading the engine ECU; nothing downstream changes.
* The QNX-specific code paths (pulse timer, sporadic server, resource managers,
  `procmgr_ability`) are written against the QNX 8.0 APIs and must be compiled and
  checked on a target; `qnx/nadi.secpol` is a template until compiled with
  `secpolcompile`.
* Limits are illustrative, Rotax-914-like values, not taken from a certified manual.
  Nadi is research software, not a certified engine monitor.

## Sources

* Rotax 914 in the MQ-1 Predator and IAI Heron: https://en.wikipedia.org/wiki/Rotax_914
* Predator lost to engine failure, clogged oil filter: https://www.nbcnews.com/technolog/drones-crash-lot-militarys-safety-lessons-may-help-civilians-1c8932488
* MQ-1B lost to engine failure from a cracked crankshaft: https://www.airandspaceforces.com/1130engine
* Rotax iS engines publish engine data on a CANaerospace bus: https://www.flyrotax.com/p/products/technology
* Adaptive partitioning scheduler not available in QNX 8.0 (QNX forum): https://community.qnx.com/sf/go/post122569

## Licence

MIT, see [LICENSE](LICENSE).
