#!/bin/bash
# Rebuild Nadi for QNX and push binaries + dashboard into the already running QEMU VM.
# Use after qnx/qemu_demo.sh has booted the VM once.   Usage: qnx/redeploy.sh
set -e
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SDP="${QNX_SDP:-$HOME/qnx800}"
PASS=root
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR"
source "$SDP/qnxsdp-env.sh" > /dev/null
cd "${NADI_VMDIR:-$HOME/nadi-vm}" 2>/dev/null || true
IP="${NADI_VM_IP:-$(mkqnximage --getip 2>/dev/null || echo 172.31.1.42)}"
echo "== build (qcc, x86_64)"
make -C "$HERE" TARGET=qnx ARCH=x86_64 | tail -2
echo "== deploy to $IP"
sshpass -p "$PASS" ssh $SSH_OPTS root@"$IP" "slay -f nadi_super nadi_engine nadi_twin nadi_diag nadi_bridge 2>/dev/null; mkdir -p /data/nadi/bin /data/nadi/web"
sleep 1
sshpass -p "$PASS" scp $SSH_OPTS "$HERE"/build-qnx-x86_64/nadi_* root@"$IP":/data/nadi/bin/
sshpass -p "$PASS" scp -r $SSH_OPTS "$HERE"/web/. root@"$IP":/data/nadi/web/
echo "== start"
sshpass -p "$PASS" ssh $SSH_OPTS root@"$IP" \
    "cd /data/nadi && (./bin/nadi_super -d web > /tmp/nadi.log 2>&1 &) ; sleep 2; cat /tmp/nadi.log; pidin | grep nadi"
pkill -f "ssh .*-L 0.0.0.0:8080" 2>/dev/null || true
setsid nohup sshpass -p "$PASS" ssh $SSH_OPTS -o ServerAliveInterval=15 -N -L 0.0.0.0:8080:127.0.0.1:8080 root@"$IP" > /tmp/nadi-tunnel.log 2>&1 < /dev/null &
sleep 2
echo "Open http://localhost:8080/"
