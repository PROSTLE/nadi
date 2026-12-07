# QNX Global Hackathon 2026: submission checklist

Deadline: 15 Dec 2026, 2:00 pm ET (16 Dec, 12:30 am IST). Aim to submit by the night of 14 Dec, then edit.

Rules-driven items
- [ ] Public GitHub repo, MIT licence visible in the About section
- [x] Repo shows it builds for / runs on QNX 8.0: docs/qnx_build_log.txt, docs/qnx_selftest.txt (pidin + /dev/nadi/health)
- [ ] README states QNX version, target (QEMU x86_64) and toolchain (done, check after first target build)
- [ ] Demo video under 3 minutes, public on YouTube, footage on the target device, no licensed music
- [ ] Devpost text: features, and "how it uses QNX" with file and function pointers
      (copy the "Where QNX is used" table from the README)
- [ ] Category: Automotive & Mobility
- [ ] Project created during the submission period (this repo is new; say so)
- [ ] Team: anyone whose code is in the repo is on the Devpost team

Before you trust the numbers
- [x] Build on QNX with qcc (clean build, 7 Dec; docs/qnx_build_log.txt)
- [ ] Run `nadi_eval -n 50` on the target too: same model, now on QNX
- [x] Twin timing in the QNX VM with and without chaos (README, labelled as VM figures)
- [ ] Optional: a 30-minute soak run for a longer timing record
- [ ] Compile `qnx/nadi.secpol` with secpolcompile, or remove the claim

Nice to have (only if time)
- [ ] Short codelab for the Best Codelab bonus: "A 10 ms twin on QNX: timer pulses, a sporadic budget and a resource manager"
- [ ] Ask a few people to vote during community voting (15 to 29 Jan)
