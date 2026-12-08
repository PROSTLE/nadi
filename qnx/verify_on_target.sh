#!/bin/bash
# Collect evidence that Nadi builds for and runs on QNX 8.0: run from WSL/Linux
# while the QEMU target is up (qnx/qemu_demo.sh or qnx/redeploy.sh).
# Writes docs/qnx_evidence.txt and results/campaign/qnx_eval_1000.{csv,txt}.
#   qnx/verify_on_target.sh            (target 172.31.1.42, password root)
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
IP="${NADI_VM_IP:-172.31.1.42}"
PASS="${NADI_VM_PASS:-root}"
O="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR"
OUT="$HERE/docs/qnx_evidence.txt"
source "${QNX_SDP:-$HOME/qnx800}/qnxsdp-env.sh" > /dev/null 2>&1 || true
q() { sshpass -p "$PASS" ssh $O root@"$IP" "$@"; }
sec() { printf '\n===== %s =====\n$ %s\n' "$1" "$2" >> "$OUT"; q "$2" >> "$OUT" 2>&1; }

echo "Nadi on QNX 8.0: evidence collected $(date -u '+%Y-%m-%d %H:%M UTC') from target $IP" > "$OUT"
echo "Host binaries built with: $(qcc -V 2>&1 | head -1 || true)" >> "$OUT"
printf '\n===== host: binaries are QNX ELF files =====\n$ file build-qnx-x86_64/nadi_*\n' >> "$OUT"
(cd "$HERE" && file build-qnx-x86_64/nadi_* 2>&1 | sed 's/, BuildID.*//') >> "$OUT"

sec "target OS" "uname -a; pidin info | head -4"
sec "Nadi processes: priority + policy (f = FIFO, s = SPORADIC)" "pidin | grep -E 'nadi_|pid '"
sec "resource managers registered by Nadi" "ls -l /dev/nadi"
sec "the twin's verdict, read as a file" "cat /dev/nadi/health"
sec "fault injection device" "cat /dev/nadi/fault"
sec "inject a fault through the file system, then clear it" "echo 'oil_filter_clog 300' > /dev/nadi/fault; sleep 2; head -1 /dev/nadi/fault; echo clear > /dev/nadi/fault; sleep 1; head -1 /dev/nadi/fault"
sec "system log (slog2) written by Nadi" "slog2info 2>/dev/null | grep -E 'nadi_(twin|diag|engine|super)' | tail -25"
sec "shared memory object" "ls -l /dev/shmem/ | grep -i nadi"
printf '\n===== live execution trace (first events of /api/trace) =====\n' >> "$OUT"
curl -s "http://127.0.0.1:8080/api/trace?since=0" | head -c 600 >> "$OUT"; echo >> "$OUT"

# 1,000-mission evaluation on the target, compared with the host run
printf '\n===== 1,000-mission evaluation run ON QNX (nadi_eval, priority 10, beside the live twin) =====\n' >> "$OUT"
q "cd /tmp && /data/nadi/bin/nadi_eval -n 1000 -s 1 -c /tmp/qnx_eval_1000.csv > /tmp/qnx_eval_1000.txt 2>&1"
for f in qnx_eval_1000.csv qnx_eval_1000.txt; do sshpass -p "$PASS" scp $O root@"$IP":/tmp/$f "$HERE/results/campaign/$f"; done
cat "$HERE/results/campaign/qnx_eval_1000.txt" >> "$OUT"
printf '\n===== same seeds on the host vs on QNX =====\n' >> "$OUT"
if cmp -s "$HERE/results/campaign/missions_1000.csv" "$HERE/results/campaign/qnx_eval_1000.csv"; then
  echo "results/campaign/missions_1000.csv (host) and qnx_eval_1000.csv (QNX) are byte-identical" >> "$OUT"
else
  python3 - "$HERE/results/campaign/missions_1000.csv" "$HERE/results/campaign/qnx_eval_1000.csv" >> "$OUT" <<'PY'
import csv, sys
a = list(csv.DictReader(open(sys.argv[1]))); b = list(csv.DictReader(open(sys.argv[2])))
same = sum(1 for x, y in zip(a, b) if x == y)
keys = ["nadi_alert_s", "redline_s", "diag_at_alert"]
same_k = sum(1 for x, y in zip(a, b) if all(x[k] == y[k] for k in keys))
print(f"{len(a)} host rows, {len(b)} QNX rows; identical rows: {same}; identical alert/redline/diagnosis: {same_k}")
PY
fi
echo "done: $OUT"
