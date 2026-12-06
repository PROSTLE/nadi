# QNX Global Hackathon 2026: submission checklist

Deadline: 15 Dec 2026, 2:00 pm ET (16 Dec, 12:30 am IST). Aim to submit by the night of 14 Dec, then edit.

Rules-driven items
- [ ] Public GitHub repo, MIT licence visible in the About section
- [ ] Repo shows it builds for / runs on QNX 8.0: commit the `make TARGET=qnx` output log
      and a screenshot of `pidin` + `cat /dev/nadi/health` on the target in `docs/`
- [ ] README states QNX version, target (QEMU x86_64) and toolchain (done, check after first target build)
- [ ] Demo video under 3 minutes, public on YouTube, footage on the target device, no licensed music
- [ ] Devpost text: features, and "how it uses QNX" with file and function pointers
      (copy the "Where QNX is used" table from the README)
- [ ] Category: Automotive & Mobility
- [ ] Project created during the submission period (this repo is new; say so)
- [ ] Team: anyone whose code is in the repo is on the Devpost team

Before you trust the numbers
- [ ] Build on QNX with qcc and fix anything the compiler flags in `src/rt/rt.c`
      (pulse timer, sporadic server, resource managers, procmgr_ability)
- [ ] Run `nadi_eval -n 50` on the target too: same model, now on QNX
- [ ] Record the twin's period min/avg/max and misses in the QNX VM after 30 minutes,
      with and without `chaos hog`; put the numbers in the README, labelled as VM figures
- [ ] Compile `qnx/nadi.secpol` with secpolcompile, or remove the claim

Nice to have (only if time)
- [ ] Short codelab for the Best Codelab bonus: "A 10 ms twin on QNX: timer pulses, a sporadic budget and a resource manager"
- [ ] Ask a few people to vote during community voting (15 to 29 Jan)
