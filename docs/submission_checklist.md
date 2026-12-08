# QNX Global Hackathon 2026: submission checklist

Deadline: 15 Dec 2026, 2:00 pm ET (16 Dec, 12:30 am IST). **Submit on 13 Dec**, then edit until
the deadline. No code pushes in the last hour.

## Only you can do these

- [ ] Create the public repo `PROSTLE/nadi` and push (`git push -u origin main`). Put "MIT" in the
      About section and the demo link https://prostle.github.io/nadi/ as the website.
- [ ] Settings → Pages → Source: **GitHub Actions**. The workflow `.github/workflows/pages.yml`
      then publishes `web/` on every push. Open the link once to check it plays.
- [ ] Codelab pull request (Best Codelab bonus):
  1. Fork https://github.com/qnx/codelabs
  2. Copy `codelab/qnx-sporadic-budget-trace/` into `markdown/qnx-sporadic-budget-trace/`
     (only the `.md` file is needed; the programs are inside it)
  3. Set `published:` in its header to the day you open the PR
  4. Open the PR; put its URL in the Devpost codelab field
- [ ] Record the video (`docs/demo_script.md`, under 3 minutes), upload to YouTube as **Public**,
      no licensed music.
- [ ] Devpost form: text from `docs/devpost.md`, category **Robotics & Medical**, tick the two bonus
      prizes, repository URL, video URL, codelab URL, screenshots (`docs/dashboard.png` and a fresh
      one of the QNX view).
- [ ] Team: anyone whose code is in the repo must be on the Devpost team (only you).
- [ ] Community Choice, 15 to 29 Jan 2027: `docs/community_vote.md`.

## Done and where the evidence is

- [x] Builds for QNX 8.0 x86_64 and aarch64le with `qcc`: `docs/qnx_build_log.txt`, `docs/qnx_arm_evidence.txt`
- [x] Runs on QNX 8.0 (QEMU): `docs/qnx_evidence.txt` (development image), `docs/qnx_hardened_evidence.txt` (hardened image, policy enforced)
- [x] README names QNX version, target and toolchain, and points to files and functions for every QNX feature
- [x] Same 1,000 missions on QNX and on the host give byte-identical results (`docs/qnx_evidence.txt`)
- [x] Security policy generated, reviewed, compiled and enforced (`qnx/secpol/`), replacing the old untested template
- [x] Escalation test on both images (`results/escalation/`)
- [x] Kernel traces with `tracelogger` (`results/kernel_trace/`)
- [x] Baseline: physics twin vs learned models vs redline (`results/baseline/`)
- [x] Impact page with sources (`docs/impact.md`)
- [x] Codelab written and every step run on the QNX VM (`codelab/outputs/`)

## Not done (say so if asked)

- [ ] The aarch64 build has not run: no ARM QEMU board support in this SDP, no Raspberry Pi
- [ ] No real engine data
