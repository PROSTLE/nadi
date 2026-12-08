#!/bin/bash
# Exercise Nadi on the hardened VM while secpolgenerate is watching, then
# collect the security policy it generated (qnx/hardened_image.sh open first).
#
#   qnx/secpol_exercise.sh            -> qnx/secpol/generated.secpol
#
# Everything Nadi does in normal use and in every chaos test is done once, so
# the generated rules cover it: start-up, fault injection through the
# dashboard and through /dev/nadi/fault, reading /dev/nadi/health, a new
# flight, the crash/hang/hog/escalate tests and the supervisor's restarts,
# slog2 logging, a kernel trace, and the dashboard's HTTP traffic.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
VMDIR="${NADI_HARD_VMDIR:-$HOME/nadi-vm-hard}"
IP="$(cat "$VMDIR/ip")"
API="http://127.0.0.1:8081"
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5"
SSH="sshpass -p root ssh $SSH_OPTS root@$IP"
post() { curl -s -X POST "$API$1" > /dev/null || echo "   (POST $1 failed)"; }
mkdir -p "$HERE/qnx/secpol"

echo "== dashboard traffic"
for p in / /api/state "/api/trace?since=0" /api/history /js/app.js /data/ml.json; do curl -s -o /dev/null "$API$p"; done
echo "== fault injection (dashboard and /dev/nadi/fault), health readout"
post "/api/fault?type=oil_filter_clog&ramp=60"; sleep 4
$SSH 'cat /dev/nadi/health > /dev/null; echo "coolant_loss 60" > /dev/nadi/fault; sleep 2; echo clear > /dev/nadi/fault'
post "/api/fault?type=clear"
post "/api/reset"; sleep 3
echo "== chaos: crash, hang, hog, escalate"
post "/api/chaos?cmd=crash"; sleep 4
post "/api/chaos?cmd=hang"; sleep 7
post "/api/chaos?cmd=hog"; sleep 17
python3 "$HERE/tools/escalate_test.py" "$API" -o "$HERE/results/escalation/hardened_image_open.json"
echo "== logs and a short kernel trace"
$SSH 'slog2info -b nadi_twin > /dev/null 2>&1; slog2info -b nadi_super > /dev/null 2>&1; tracelogger -w -F1 -s 1 -f /tmp/t.kev > /dev/null 2>&1; rm -f /tmp/t.kev; pidin -f an_ > /dev/null'
sleep 2
echo "== collect the generated policy and any errors"
$SSH 'cat /dev/secpolgenerate/policy' > "$HERE/qnx/secpol/generated.secpol"
$SSH 'cat /dev/secpolgenerate/errors' > "$HERE/qnx/secpol/generated.errors" || true
wc -l "$HERE/qnx/secpol/generated.secpol"
grep -n -A12 'Rules for type nadi_' "$HERE/qnx/secpol/generated.secpol" | head -120
