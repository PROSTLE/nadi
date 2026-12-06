#!/bin/sh
# Build Nadi for a QNX 8.0 target and copy it over.
#
#   source ~/qnx800/qnxsdp-env.sh            # QNX SDP 8.0 environment
#   qnx/deploy.sh 192.168.1.50                 # Raspberry Pi 5 (aarch64le)
#   ARCH=x86_64 qnx/deploy.sh 127.0.0.1 2222   # QNX in QEMU, ssh forwarded to 2222
#
# Then on the target:
#   cd ~/nadi && sudo ./bin/nadi_super -d web
# and open http://<target-ip>:8080/ on your laptop.
set -e
IP=${1:?usage: deploy.sh <target-ip> [ssh-port]}
PORT=${2:-22}
ARCH=${ARCH:-aarch64le}
USER=${QNX_USER:-qnxuser}
cd "$(dirname "$0")/.."

make TARGET=qnx ARCH="$ARCH"
OUT=build-qnx-$ARCH

ssh -p "$PORT" "$USER@$IP" "mkdir -p nadi/bin nadi/web"
scp -P "$PORT" $OUT/nadi_super $OUT/nadi_engine $OUT/nadi_twin $OUT/nadi_diag \
    $OUT/nadi_bridge $OUT/nadi_ctl $OUT/nadi_eval "$USER@$IP:nadi/bin/"
scp -P "$PORT" web/index.html "$USER@$IP:nadi/web/"
echo "Deployed. On the target: cd ~/nadi && sudo ./bin/nadi_super -d web"
