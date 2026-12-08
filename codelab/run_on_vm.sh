#!/bin/bash
# Build the codelab programs and run every step on the QNX VM, recording the
# outputs the codelab quotes (codelab/outputs/). Run from WSL, VM booted.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
source "${QNX_SDP:-$HOME/qnx800}/qnxsdp-env.sh" > /dev/null
IP="${NADI_VM_IP:-172.31.1.42}"
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR"
SSH="sshpass -p root ssh $SSH_OPTS root@$IP"
O="$HERE/outputs"; mkdir -p "$O"
make -C "$HERE/src" ARCH=x86_64 2>&1 | tail -2
sshpass -p root scp $SSH_OPTS "$HERE/src/periodic" "$HERE/src/hog" root@"$IP":/tmp/
# keep Nadi out of the way while measuring
$SSH "slay -f nadi_super nadi_engine nadi_twin nadi_diag nadi_bridge 2>/dev/null; sleep 1" || true

echo "== step 3: periodic task alone"
$SSH "/tmp/periodic -s 5" | tee "$O/periodic_alone.txt"
echo "== step 4: hog with a default channel"
$SSH "on -C 0 /tmp/hog -s 5" | tee "$O/hog_default.txt"
echo "== step 5: kernel trace of the same"
$SSH "rm -f /tmp/hog.kev; on -C 0 /tmp/hog -s 6 > /dev/null & sleep 2; tracelogger -w -F1 -s 2 -f /tmp/hog.kev > /dev/null 2>&1; wait"
sshpass -p root scp $SSH_OPTS root@"$IP":/tmp/hog.kev /tmp/hog.kev
traceprinter -n -f /tmp/hog.kev -o /tmp/hog.txt
python3 "$HERE/src/prio_share.py" /tmp/hog.txt hog | tee "$O/trace_default.txt"
grep -m 6 -E 'SND_PULSE_EXE|THREADY' /tmp/hog.txt | head -6 > "$O/trace_excerpt.txt" || true
echo "== step 6: hog with _NTO_CHF_FIXED_PRIORITY"
$SSH "on -C 0 /tmp/hog -f -s 5" | tee "$O/hog_fixed.txt"
$SSH "rm -f /tmp/hog.kev; on -C 0 /tmp/hog -f -s 6 > /dev/null & sleep 2; tracelogger -w -F1 -s 2 -f /tmp/hog.kev > /dev/null 2>&1; wait"
sshpass -p root scp $SSH_OPTS root@"$IP":/tmp/hog.kev /tmp/hog_fixed.kev
traceprinter -n -f /tmp/hog_fixed.kev -o /tmp/hog_fixed.txt
python3 "$HERE/src/prio_share.py" /tmp/hog_fixed.txt hog | tee "$O/trace_fixed.txt"
echo "== step 7: periodic task and hog on the same CPU"
$SSH "on -C 0 /tmp/hog -f -s 8 > /dev/null & sleep 1; on -C 0 /tmp/periodic -s 5; wait" | tee "$O/periodic_with_hog.txt"
echo "== restart Nadi"
$SSH "cd /data/nadi && (./bin/nadi_super -d web > /tmp/nadi.log 2>&1 &); sleep 2; head -1 /tmp/nadi.log"
