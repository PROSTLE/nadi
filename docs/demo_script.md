# Demo video script (target 2:30, hard limit 3:00)

One story, one climax. Record with the QNX 8.0 VM as the target (rules: footage on the target device):
show its console or an ssh session into it. Screen layout: dashboard on the left two
thirds, a QNX terminal (ssh root@<vm-ip>) on the right third.

Before recording: `qnx/qemu_demo.sh` in WSL, let the twin finish
learning (about one minute with the default 8x fast-forward), set the ramp to 90 s.

| Time | Picture | Words (voice-over) |
|---|---|---|
| 0:00 | Black screen, one line of text, then the dashboard | "In 2011 a Predator drone flew for eighteen hours, then fell out of the sky. Clogged oil filter. The engine had been telling us for a long time. Nobody on board was listening." |
| 0:15 | Dashboard, NOMINAL, eight channels tracking their twin | "This is Nadi. A physics model of the engine runs on board, on QNX, every ten milliseconds, and predicts what every sensor should read right now." |
| 0:30 | Terminal: `pidin` showing the processes and priorities, `cat /dev/nadi/health` | "Five ordinary QNX processes. The twin has the top priority and is woken by a kernel timer pulse. Its verdict is a file: anything on the aircraft can read it." |
| 0:45 | Click "Oil filter clogging". Race card starts | "Now let's clog the oil filter." |
| 0:55 | Oil pressure card turns amber, then red. Diagnosis: Oil filter clogging. Redline lane still grey | "Seconds later Nadi raises an alert and names the fault. Look at the gauges: every value is still inside its limits. A conventional engine monitor shows nothing." |
| 1:15 | Time-to-limit counts down. Redline lane fills | "Nadi estimates time to the limit... the redline alarm only fires now, about a minute later in this fast demo. Across 350 simulated missions with realistic growth rates, the median lead is five minutes." |
| 1:35 | Click "Crash it", then "Hang it". Process table flashes, restarts counted. Twin timing panel unchanged | "Now the part only an RTOS lets you show. I crash the diagnosis process. I hang it. The supervisor restarts it, and the twin does not miss a single 10 ms tick: separate address spaces, a microkernel." |
| 1:55 | Click "Hog the CPU 15 s". Terminal: `pidin -p nadi_diag` showing SCHED_SPORADIC | "I make it spin the CPU. It runs under a sporadic-server budget, 20 milliseconds per 100, so it cannot starve anything that matters." |
| 2:10 | `results/test_scoreboard.txt` | "Measured, not claimed: 306 of 306 faults detected, zero false alerts on the test set, four in 300 on validation. Every number is in the repo, with its limits." |
| 2:25 | Dashboard, EGT sensor drift injected earlier: "EGT sensor drift (engine OK)" | "And when it is the sensor, not the engine, Nadi says so. A redline monitor would have shut down a healthy engine." |
| 2:35 | Title card: Nadi · QNX 8.0 · github link | "Nadi. Listen to the engine before it stops." |

Tips
* Do not tour every button. One fault, three chaos clicks, one sensor case.
* No music with a licence problem; silence or your own voice is fine.
* Upload to YouTube as public; check it plays logged out.
