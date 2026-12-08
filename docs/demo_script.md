# Demo video script (target 2:45, hard limit 3:00)

One story, one climax. Record with the QNX 8.0 VM as the target (rules: footage on the
target device): cut to an ssh session into it twice. Dashboard full screen (F11) in Chrome.

Before recording: run `qnx/qemu_demo.sh` (or `qnx/redeploy.sh` if the VM is up) in WSL, open
`http://localhost:8080/`, visit each view once so it has loaded, then press 1. For the 2:20
shot also run `qnx/hardened_image.sh secure` and open `http://localhost:8081/` in a second tab
(QNX view).
Easiest path: press `D` and let the guided demo drive (it starts a new flight on the runway);
talk over it. Close other heavy apps: in a VM the twin shares the CPU with Windows.

| Time | Picture | Words (voice-over) |
|---|---|---|
| 0:00 | Black, one line of text, then Command view: UAV on the runway at dusk | "In 2011 a Predator drone flew for eighteen hours, then fell out of the sky. Clogged oil filter. The engine had been telling us for a long time. Nobody on board was listening." |
| 0:15 | Take-off roll, rotation, gear retracts, climb; health panel "LEARNING" | "This is Nadi. A physics twin of the engine runs on board, on QNX, every ten milliseconds. During the climb it learns this particular engine." |
| 0:32 | Instrument tapes: white pointers on magenta bugs | "Eight engine sensors. White is what the sensor reads, magenta is what the twin says it should read." |
| 0:42 | Engine view, x-ray, turntable | "The engine, live: heat, oil, coolant, fuel and propeller speed all come from the stream." |
| 0:52 | Terminal: `pidin -f aNpPl` and `cat /dev/nadi/health` | "Five QNX processes. The twin has the top priority and is woken by a kernel timer pulse. Its verdict is a file anything on the aircraft can read." |
| 1:02 | Command view, click OIL FILTER | "Now let's clog the oil filter." |
| 1:08 | Twin view: OIL P jumps to the top of the ranking, leaves the magenta band; red ridge in 3D | "Oil pressure sags, but stays far above its redline. A normal alarm shows nothing. The twin knows what it should be at this power and altitude, and the gap is out of tolerance." |
| 1:25 | Engine view: oil filter glowing red | "Alert. Nadi names the cause and the part to check." |
| 1:32 | Learning view: dot moves into the oil-filter cloud; "why" bars | "Why: the pattern lands in the oil-filter cluster; these bars show which signals drove it." |
| 1:45 | Command view: early-warning timer, redline marker on the timeline | "The redline alarm fires only now. Across 1,000 test missions the median warning was five minutes, two fault types never trip a redline at all, and the datasets are in the repo." |
| 2:00 | QNX view: scheduler trace. Click CRASH, then CPU HOG | "This is the live scheduler trace from the aircraft. I crash the diagnosis process: it restarts, and the twin's 10 ms beat in the top lane never stops. Now it hogs the CPU: QNX's sporadic server gives it 20 ms per 100 at priority 20, then drops it to 5." |
| 2:20 | Second browser tab, the hardened VM (`localhost:8081`), QNX view: click ESCALATE; the log line shows "asked for 62, ran at 20, refused by the OS" | "Worse: the diagnosis tries to take priority 62, above the sensors. On a stock image QNX lets it. On Nadi's hardened image every process has its own security type, and the OS holds it at 20." |
| 2:38 | Title card: Nadi · QNX 8.0 · GitHub link | "Nadi. Listen to the engine before it stops." |

Tips
* One fault, the chaos clicks, nothing else.
* "Slow" ramp gives a longer, more realistic lead; "fast" if short of time.
* No music with a licence problem; silence or your own voice is fine.
* Upload to YouTube as public; check it plays logged out.
