#!/bin/bash
# Capture a QNX kernel event trace (System Profiler .kev) of Nadi while the
# diagnosis process hogs the CPU, then check the dashboard's scheduler trace
# against the kernel's own record of who ran when.
#
#   qnx/kernel_trace.sh [seconds]        (VM booted, Nadi running)
#
# Writes results/kernel_trace/nadi_hog.kev.gz  gunzip, open in the QNX IDE System Profiler
#        results/kernel_trace/summary.txt     what tools/kev_analyze.py found
#        results/kernel_trace/app_trace.json  the dashboard's trace of the same seconds
# (the full traceprinter text dump is ~10 MB and is not kept)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SDP="${QNX_SDP:-$HOME/qnx800}"
source "$SDP/qnxsdp-env.sh" > /dev/null
IP="${NADI_VM_IP:-172.31.1.42}"
SECS="${1:-4}"
PASS=root
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR"
SSH="sshpass -p $PASS ssh $SSH_OPTS root@$IP"
OUT="${NADI_KT_OUT:-$HERE/results/kernel_trace}"
mkdir -p "$OUT"

echo "== start tracelogger on the target for ${SECS}s (wide events, kernel-call class off: -F1)"
# tracelogger runs in the foreground of its own ssh session (a detached one is
# cut off when that session closes); -D1 flushes the kernel buffers every second
$SSH "rm -f /tmp/nadi_hog.kev; tracelogger -w -F1 -D1 -s $SECS -A SCENARIO=nadi_diag_hog -f /tmp/nadi_hog.kev" \
    > /tmp/tracelogger.log 2>&1 &
TL=$!
sleep 1
echo "== diagnosis hog starts (POST /api/chaos?cmd=hog)"
curl -s -X POST "http://127.0.0.1:8080/api/chaos?cmd=hog" > /dev/null
sleep $((SECS - 1))
curl -s "http://127.0.0.1:8080/api/trace?since=0" > "$OUT/app_trace.json"
wait $TL || true
tail -3 /tmp/tracelogger.log
$SSH "ls -l /tmp/nadi_hog.kev"
sshpass -p $PASS scp $SSH_OPTS root@"$IP":/tmp/nadi_hog.kev "$OUT/nadi_hog.kev"
echo "== traceprinter (host)"
TXT=/tmp/nadi_hog.txt
traceprinter -n -f "$OUT/nadi_hog.kev" -o "$TXT"
python3 "$HERE/tools/kev_analyze.py" "$TXT" "$OUT/app_trace.json" | tee "$OUT/summary.txt"
mv /tmp/nadi_hog_summary.json "$OUT/summary.json"
cp /tmp/tracelogger.log "$OUT/tracelogger.log"
gzip -f -9 "$OUT/nadi_hog.kev"
rm -f "$OUT/nadi_hog.txt"
ls -l "$OUT"
