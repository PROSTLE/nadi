#!/bin/bash
# Nadi self-test on Linux/WSL: start everything, inject a fault, abuse the
# diagnosis process, and print what the twin saw. Run as root for SCHED_FIFO.
#   sudo scripts/selftest.sh | tee docs/selftest_linux.txt
set -u
cd "$(dirname "$0")/.."
make -s
pkill -INT nadi_super 2>/dev/null; sleep 1
./build/nadi_super -d web -p 8080 > /tmp/nadi.log 2>&1 &
echo "== $(date -u +%FT%TZ)  $(uname -sr)  $(nproc) CPUs"
sleep 62
echo "== after the twin learned the engine (healthy)"
./build/nadi_ctl
./build/nadi_ctl fault oil_filter_clog 90
sleep 30
echo "== 30 s into an oil-filter fault"
./build/nadi_ctl | head -6
./build/nadi_ctl chaos hog
sleep 16
echo "== after nadi_diag spun the CPU for 15 s"
./build/nadi_ctl | tail -6
./build/nadi_ctl chaos crash
sleep 3
./build/nadi_ctl chaos hang
sleep 6
echo "== after nadi_diag was crashed, then hung"
./build/nadi_ctl
sleep 45
echo "== end"
./build/nadi_ctl | head -6
pkill -INT nadi_super
sleep 1
echo "== supervisor log"
cat /tmp/nadi.log
