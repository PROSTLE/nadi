# Demo video script (target 2:40, hard limit 3:00)

One story, one climax. Record with the QNX 8.0 VM as the target (rules: footage on the
target device): show an ssh session into it at least twice. Screen layout: the dashboard
full screen; cut to the QNX terminal for the two terminal shots.

Before recording: run `qnx/qemu_demo.sh` in WSL, open `http://localhost:8080/` in Chrome
(full screen, F11), press 2 once so the engine view has loaded, then press 1.
Easiest path: press `D` and let the guided demo drive; talk over it. The captions can
stay on screen or be removed in editing.

| Time | Picture | Words (voice-over) |
|---|---|---|
| 0:00 | Black screen, one line of text, then the Command view: the drone flying over terrain | "In 2011 a Predator drone flew for eighteen hours, then fell out of the sky. Clogged oil filter. The engine had been telling us for a long time. Nobody on board was listening." |
| 0:15 | Command view, "Learning this engine" ring filling | "This is Nadi. A physics twin of the engine runs on board, on QNX, every ten milliseconds, and first learns this particular engine." |
| 0:30 | Engine view, x-ray on, turntable | "Everything you see is live: head and exhaust temperature, oil and coolant flow, propeller speed. Eight sensors, each with the twin's prediction beside it." |
| 0:45 | Terminal: `pidin -f aNpPl` showing the processes and priorities, `cat /dev/nadi/health` | "Five QNX processes. The twin has the top priority and is woken by a kernel timer pulse. Its verdict is a file: anything on the aircraft can read it." |
| 0:58 | Command view, click "Oil filter clogging" | "Now let's clog the oil filter." |
| 1:05 | Twin view: oil-pressure line leaves the blue band, red ridge rises in the 3D surface | "Oil pressure sags, but stays far above its redline. A normal engine monitor shows nothing. The twin knows what the pressure should be at this power and altitude, and the gap is already out of tolerance." |
| 1:20 | Engine view: oil filter glowing red, "suspect" in the parts list | "Alert. Nadi names the cause and the part to check." |
| 1:28 | Learning view: the live dot moves into the oil-filter cloud | "Why: the live residual pattern lands in the oil-filter cluster the model learned from simulated fault flights." |
| 1:40 | Command view: lead-time banner, redline marker appears on the timeline | "The conventional redline alarm fires only now. In this fast demo that is about a minute. Across 350 test missions with realistic fault growth, the median warning is several minutes." |
| 1:55 | QNX view: click Crash, then Hang. Process row flashes, restarts counted, period stays 10.000 ms | "Now the part only an RTOS lets you show. I crash the diagnosis process. I hang it. The supervisor restarts it, and the twin does not miss a tick: separate address spaces, a microkernel." |
| 2:12 | Click "Hog the CPU". Terminal: `pidin -p nadi_diag` showing the sporadic policy | "I make it spin the CPU. It runs under a sporadic-server budget, 20 milliseconds per 100, so it cannot starve anything that matters." |
| 2:25 | Learning view, skyline of the 350 test missions | "Measured, not claimed: every number is in the repo, with its limits." |
| 2:35 | Title card: Nadi · QNX 8.0 · GitHub link | "Nadi. Listen to the engine before it stops." |

Tips
* One fault, the chaos clicks, nothing else. Do not tour every button.
* Use the "fast" ramp only if you are short of time; "slow" gives a longer, more realistic lead.
* No music with a licence problem; silence or your own voice is fine.
* Upload to YouTube as public; check it plays logged out.
