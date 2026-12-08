# QNX codelab: Keep a CPU Hog Inside Its Budget on QNX 8.0

[`qnx-sporadic-budget-trace/qnx-sporadic-budget-trace.md`](qnx-sporadic-budget-trace/qnx-sporadic-budget-trace.md)
is a codelab in the format of the [QNX Codelabs](https://qnx.github.io/codelabs/) site
(github.com/qnx/codelabs, `markdown/<id>/<id>.md`). It is self-contained: the programs are
in the text.

It comes from Nadi: the twin's scheduler trace showed that queued timer pulses were lifting
the diagnosis process back above its SCHED_SPORADIC budget. The codelab reproduces the bug in
two small programs, finds it with `tracelogger`, and fixes it with `_NTO_CHF_FIXED_PRIORITY`.

| Path | What |
|---|---|
| `src/periodic.c`, `src/hog.c`, `src/prio_share.py`, `src/Makefile` | the same programs as in the text, ready to build |
| `run_on_vm.sh` | builds them and runs every step on a QNX 8.0 VM, recording the outputs |
| `outputs/` | the outputs quoted in the codelab, recorded on QNX 8.0 x86_64 under QEMU/KVM on 8 Dec 2026 |
