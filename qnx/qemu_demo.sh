#!/bin/bash
# One command from a fresh QNX SDP install to Nadi running in a QNX 8.0 VM.
# Free: QNX Everywhere licence + QEMU. Run inside WSL2 Ubuntu (or any Ubuntu).
#
#   qnx/qemu_demo.sh            build, create/boot the VM, deploy, start Nadi
#   qnx/qemu_demo.sh stop       stop Nadi and the VM
#
# Then open http://localhost:8080/ in your Windows browser.
#
# Needs: QNX SDP 8.0 installed at ~/qnx800 (or QNX_SDP=/path), plus
#        sudo apt install qemu-system-x86 sshpass openssh-client make
# The QNX image's demo users have the password equal to the user name
# (root/root, qnxuser/qnxuser): deliberately insecure, for development only.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
SDP="${QNX_SDP:-$HOME/qnx800}"
VMDIR="${NADI_VMDIR:-$HOME/nadi-vm}"
PASS=root
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR"

if [ ! -f "$SDP/qnxsdp-env.sh" ]; then
    echo "QNX SDP 8.0 not found at $SDP (set QNX_SDP=...)."
    echo "Install it with the QNX Software Center using your free QNX Everywhere licence."
    exit 1
fi
# shellcheck disable=SC1091
source "$SDP/qnxsdp-env.sh" > /dev/null

if [ "${1:-}" = "stop" ]; then
    (cd "$VMDIR" && mkqnximage --stop) || true
    pkill -f "ssh .*-L 0.0.0.0:8080" || true
    exit 0
fi

echo "== 1/5 build Nadi for QNX x86_64"
make -C "$HERE" TARGET=qnx ARCH=x86_64 2>&1 | tee "$HERE/docs/qnx_build_log.txt" | tail -3

echo "== 2/5 QNX 8.0 virtual machine"
mkdir -p "$VMDIR"
cd "$VMDIR"
if [ ! -f local/options ]; then
    mkqnximage --type=qemu --arch=x86_64
fi
if [ -e /dev/kvm ]; then echo "   KVM available: the VM runs on the real CPU"; else echo "   no KVM: the VM is emulated (slower, noisier timing)"; fi
# Network for the VM: QNX's helper wants a bridge (br0, 172.31.1.0/24) with
# DHCP from dnsmasq. Its check-net script calls net.sh without arguments when
# run as root, so set it up directly. Must be redone after WSL restarts.
for t in brctl arp dnsmasq; do
    command -v $t > /dev/null || { echo "   installing network tools"; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq bridge-utils net-tools dnsmasq > /dev/null; break; }
done
HELPER=$(qemu-system-x86_64 --help | grep qemu-bridge-helper | head -n 1 | sed 's/.*default=\([^)]*\)).*/\1/')
CONF=$(strings "$HELPER" | grep /bridge.conf | head -1)
SUDO=""; [ "$(id -u)" = 0 ] || SUDO=sudo
$SUDO bash "$QNX_HOST/../../common/mkqnximage/qemu/net.sh" "$HELPER" "$CONF" nat
# On WSL, net.sh's own dnsmasq clashes with WSL's DNS on port 53; DHCP is all
# the VM needs, so run dnsmasq with DNS switched off (--port=0).
if ! pgrep -f 'dnsmasq.*interface=br0' > /dev/null; then
    $SUDO dnsmasq --port=0 --interface=br0 --bind-interfaces \
        --dhcp-range=172.31.1.2,172.31.1.254 --dhcp-leasefile=/tmp/nadi-dnsmasq.leases
fi
echo "   network: $(ip -4 addr show br0 2>/dev/null | grep -o 'inet [0-9./]*' || echo 'br0 missing')"
mkqnximage --run=-h || true
IP=$(mkqnximage --getip)
echo "   VM is up at $IP"

echo "== 3/5 deploy"
sshpass -p "$PASS" ssh $SSH_OPTS root@"$IP" "mkdir -p /data/nadi/bin /data/nadi/web"
sshpass -p "$PASS" scp $SSH_OPTS "$HERE"/build-qnx-x86_64/nadi_* root@"$IP":/data/nadi/bin/
sshpass -p "$PASS" scp $SSH_OPTS "$HERE"/web/index.html root@"$IP":/data/nadi/web/

echo "== 4/5 start Nadi on QNX"
sshpass -p "$PASS" ssh $SSH_OPTS root@"$IP" \
    "slay -f nadi_super 2>/dev/null; cd /data/nadi && (./bin/nadi_super -d web > /tmp/nadi.log 2>&1 &) ; sleep 2; cat /tmp/nadi.log; pidin | grep nadi"

echo "== 5/5 dashboard tunnel -> http://localhost:8080/"
pkill -f "ssh .*-L 0.0.0.0:8080" 2>/dev/null || true
sshpass -p "$PASS" ssh $SSH_OPTS -f -N -L 0.0.0.0:8080:127.0.0.1:8080 root@"$IP"
echo
echo "Nadi is running on QNX 8.0. Open http://localhost:8080/"
echo "On the target:  ssh root@$IP   then   cat /dev/nadi/health"
echo "                echo 'oil_filter_clog 90' > /dev/nadi/fault"
