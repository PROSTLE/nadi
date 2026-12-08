#!/bin/bash
# Evidence from the hardened image running with its security policy enforced
# (qnx/hardened_image.sh secure). Writes docs/qnx_hardened_evidence.txt and
# results/escalation/hardened_image_secure.json.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
VMDIR="${NADI_HARD_VMDIR:-$HOME/nadi-vm-hard}"
IP="$(cat "$VMDIR/ip")"
API="http://127.0.0.1:8081"
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8"
SSH="sshpass -p root ssh $SSH_OPTS root@$IP"
OUT="$HERE/docs/qnx_hardened_evidence.txt"
mkdir -p "$HERE/results/escalation"
if ! curl -s -m 3 -o /dev/null "$API/api/state"; then
    setsid nohup sshpass -p root ssh $SSH_OPTS -o ServerAliveInterval=15 -N -L 0.0.0.0:8081:127.0.0.1:8080 root@"$IP" \
        > /tmp/nadi-hard-tunnel.log 2>&1 < /dev/null &
    sleep 3
fi
restarts() { curl -s "$API/api/state" | python3 -c 'import json,sys; print(" ".join("%s=%d" % (p["name"], p["restarts"]) for p in json.load(sys.stdin)["procs"]))'; }
{
echo "Nadi on the hardened QNX 8.0 image, security policy enforced   $(date -u +%FT%TZ)"
echo "image: qnx/hardened_image.sh secure   policy: qnx/secpol/nadi.secpol"
echo
echo "== kernel and its options (-P 21s: priorities above 20 need the priority ability)"
$SSH 'uname -a; pidin arg | grep procnto | grep -v grep'
echo
echo "== the policy is loaded (secpol -Q prints its id) and Nadi started at boot, each process as its own type"
$SSH 'secpol -Q; pidin -f an_ | grep -E "nadi_| pid"; pidin | grep -E "nadi_|pid "'
echo
echo "== what the policy grants the diagnosis process"
$SSH 'secpol -f capability -t nadi_diag_t 2>&1 | head -30'
echo
echo "== even root cannot start a program as the twin's type (no settypeid rule for user_root_t)"
$SSH 'on -T nadi_twin_t /proc/boot/pidin info > /tmp/on.txt 2>&1; echo "on -T nadi_twin_t: exit status $?"; head -3 /tmp/on.txt'
echo
echo "== the resource managers work for root under the policy"
$SSH 'head -5 /dev/nadi/health; echo "coolant_loss 60" > /dev/nadi/fault && echo "fault injected"; sleep 2; echo clear > /dev/nadi/fault && echo "fault cleared"'
echo
echo "== privilege escalation test: nadi_diag asks for FIFO 62 and spins 5 s"
python3 "$HERE/tools/escalate_test.py" "$API" -o "$HERE/results/escalation/hardened_image_secure.json"
echo
echo "== crash and hang of nadi_diag under the policy: the supervisor still restarts it"
echo "before: $(restarts)"
curl -s -X POST "$API/api/chaos?cmd=crash" > /dev/null; sleep 4
curl -s -X POST "$API/api/chaos?cmd=hang" > /dev/null; sleep 7
echo "after:  $(restarts)"
echo
echo "== system log (slog2)"
$SSH 'slog2info 2>/dev/null | grep -E "nadi_" | tail -12'
echo
echo "== security errors logged by the system (empty means no denials besides the tests)"
$SSH 'slog2info 2>/dev/null | grep -i -E "secpol|denied" | tail -8'
} 2>&1 | tee "$OUT"
echo "written $OUT"
