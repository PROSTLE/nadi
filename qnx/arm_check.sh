#!/bin/bash
# Build Nadi for 64-bit ARM (aarch64le, the Raspberry Pi 4/5 architecture),
# boot a QNX 8.0 aarch64 VM under QEMU (emulated: no KVM for ARM on an x86
# PC) and check the build on it:
#   1. nadi_eval on ARM vs on the x86 host: same missions, same verdicts?
#   2. the live system: processes, priorities, /dev/nadi/health
# Output: docs/qnx_arm_evidence.txt
#
#   qnx/arm_check.sh          (needs: sudo apt install qemu-system-arm)
#   qnx/arm_check.sh stop
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SDP="${QNX_SDP:-$HOME/qnx800}"
VMDIR="${NADI_ARM_VMDIR:-$HOME/nadi-vm-arm}"
MAC=52:54:00:4e:41:52
PASS=root
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=8"
OUT="$HERE/docs/qnx_arm_evidence.txt"
N=${NADI_ARM_MISSIONS:-200}
source "$SDP/qnxsdp-env.sh" > /dev/null
mkdir -p "$VMDIR/local/snippets"
cd "$VMDIR"
if [ "${1:-}" = stop ]; then mkqnximage --stop; exit 0; fi

echo "== build for aarch64le and for the host"
make -C "$HERE" TARGET=qnx ARCH=aarch64le 2>&1 | tail -1
make -C "$HERE" TARGET=host build/nadi_eval 2>&1 | tail -1

if [ ! -e "$QNX_TARGET/aarch64le/boot/sys/startup-qemu-virt" ]; then
    {
    echo "Nadi for QNX 8.0 aarch64le   $(date -u +%FT%TZ)"
    echo
    echo "== built with qcc -Vgcc_ntoaarch64le"
    file "$HERE"/build-qnx-aarch64le/nadi_*
    echo
    echo "Not run: this SDP has no aarch64 QEMU board support (startup-qemu-virt)."
    echo "Install the aarch64 QEMU BSP with the QNX Software Center, or copy"
    echo "build-qnx-aarch64le/ to a Raspberry Pi running QNX 8.0 (qnx/deploy.sh), then re-run."
    } | tee "$OUT"
    exit 0
fi

echo "== boot a QNX 8.0 aarch64 VM (emulated, this takes a few minutes)"
mkqnximage --stop > /dev/null 2>&1 || true
mkqnximage --type=qemu --arch=aarch64le --hostname=nadi-arm --macaddr=$MAC --noprompt --run=-h \
    > /tmp/nadi-arm-mkqnximage.log 2>&1 || { tail -20 /tmp/nadi-arm-mkqnximage.log; exit 1; }
IP=""
for i in $(seq 1 100); do
    IP=$(awk -v m=$MAC '$2 == m { print $3 }' /tmp/nadi-dnsmasq.leases 2>/dev/null | tail -1)
    if [ -n "$IP" ] && sshpass -p $PASS ssh $SSH_OPTS root@"$IP" true 2> /dev/null; then break; fi
    sleep 6
done
SSH="sshpass -p $PASS ssh $SSH_OPTS root@$IP"
$SSH true || { echo "ARM VM not reachable"; exit 1; }
echo "   up at $IP"
$SSH "mkdir -p /data/nadi/bin /data/nadi/web"
sshpass -p $PASS scp $SSH_OPTS "$HERE"/build-qnx-aarch64le/nadi_* root@"$IP":/data/nadi/bin/
sshpass -p $PASS scp -r $SSH_OPTS "$HERE"/web/index.html root@"$IP":/data/nadi/web/

{
echo "Nadi on QNX 8.0 aarch64le (QEMU, emulated Cortex-A57, no KVM)   $(date -u +%FT%TZ)"
echo
echo "== the binaries are ARM"
file "$HERE"/build-qnx-aarch64le/nadi_twin "$HERE"/build-qnx-aarch64le/nadi_eval
echo
echo "== target"
$SSH "uname -a; pidin info | head -4"
echo
echo "== 1. $N missions on ARM vs the x86 host build (seeds 1..$N)"
$SSH "/data/nadi/bin/nadi_eval -n $N -s 1 -c /tmp/arm.csv" | tail -16
sshpass -p $PASS scp $SSH_OPTS root@"$IP":/tmp/arm.csv /tmp/nadi_arm.csv
"$HERE"/build/nadi_eval -n $N -s 1 -c /tmp/nadi_host.csv > /dev/null
if cmp -s /tmp/nadi_arm.csv /tmp/nadi_host.csv; then
    echo "per-mission CSV: ARM and x86 host are byte-identical ($N missions)"
else
    python3 - /tmp/nadi_arm.csv /tmp/nadi_host.csv <<'PY'
import csv, sys
a = list(csv.DictReader(open(sys.argv[1]))); b = list(csv.DictReader(open(sys.argv[2])))
same_alert = sum(1 for x, y in zip(a, b) if x["nadi_alert_s"] == y["nadi_alert_s"])
same_diag = sum(1 for x, y in zip(a, b) if x["diag_at_alert"] == y["diag_at_alert"])
dt = [abs(float(x["nadi_alert_s"]) - float(y["nadi_alert_s"])) for x, y in zip(a, b)]
print(f"per-mission CSV differs from the x86 build: alert time identical in {same_alert}/{len(a)}, "
      f"diagnosis identical in {same_diag}/{len(a)}, largest alert-time difference {max(dt):.0f} s")
print("(different floating-point rounding on ARM, e.g. fused multiply-add, can move a CUSUM crossing by a second)")
PY
fi
echo
echo "== 2. live on ARM for 60 s"
$SSH "cd /data/nadi && (./bin/nadi_super -d web > /tmp/nadi.log 2>&1 &); sleep 60; cat /tmp/nadi.log; echo; pidin | grep -E 'nadi_|pid '; echo; head -5 /dev/nadi/health; slay -f nadi_super; sleep 1"
} 2>&1 | tee "$OUT"
echo "written $OUT"
