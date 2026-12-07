#!/bin/bash
# Everything from "QNX Software Center installed" to "Nadi running on QNX 8.0".
# Run from Windows PowerShell with ONE line:
#
#   wsl -d Ubuntu-24.04 -u root -- bash /mnt/c/Lang/Hek/nadi/qnx/setup_and_run.sh
#
# It asks for your myQNX password once, in your own terminal (it is passed to
# QNX's installer and never written to disk). Every step is logged to
# docs/qnx_setup_log.txt so the results can be checked afterwards.
set -uo pipefail

REPO=/mnt/c/Lang/Hek/nadi
QSC=/root/qnx/qnxsoftwarecenter/qnxsoftwarecenter/qnxsoftwarecenter_clt
SDP=/root/qnx800
LOG=$REPO/docs/qnx_setup_log.txt
mkdir -p "$REPO/docs"
exec > >(tee "$LOG") 2>&1
echo "== Nadi QNX setup  $(date -u +%FT%TZ)"

step() { echo; echo "== $*"; }

# ---------------------------------------------------------------- 1. SDP --
if [ -f "$SDP/qnxsdp-env.sh" ]; then
    step "1/4 QNX SDP 8.0 already installed at $SDP"
else
    step "1/4 install QNX SDP 8.0 (about 1-2 GB download)"
    [ -x "$QSC" ] || { echo "QNX Software Center CLI not found at $QSC"; exit 1; }
    QUSER=${QNX_USER:-harshitaryan21@gmail.com}
    echo "myQNX account: $QUSER"
    read -r -s -p "Type your myQNX password and press Enter (nothing shows while typing): " QPASS; echo
    AUTH=(-myqnx.user "$QUSER" -myqnx.password "$QPASS")

    PAT='[A-Z0-9]{4}(-[A-Z0-9]{4}){4}'
    hide() { sed -E "s/$PAT/<licence-key>/g"; }

    echo "-- syncing licences from your myQNX account"
    "$QSC" "${AUTH[@]}" -syncLicenseKeys 2>&1 | hide
    KEYS=$("$QSC" "${AUTH[@]}" -listLicenseKeys 2>&1 | grep -oE "$PAT" | sort -u)

    BASE=com.qnx.qnx800
    if [ -z "$KEYS" ]; then
        # the account's key is not stored locally yet: the installer names
        # it when it refuses, so ask once and pick it up from the message
        echo "-- finding the licence key for $BASE"
        KEYS=$("$QSC" "${AUTH[@]}" -installBaseline "$BASE" -destination "$SDP" 2>&1 \
               | grep -oE "$PAT" | sort -u)
    fi
    echo "-- activating $(echo "$KEYS" | grep -c .) licence key(s) on this machine"
    for K in $KEYS; do
        "$QSC" "${AUTH[@]}" -activateLicenseKey "$K" 2>&1 | hide
        "$QSC" "${AUTH[@]}" -addLicenseKey "$K" 2>&1 | hide
    done
    "$QSC" "${AUTH[@]}" -activateAll 2>&1 | hide
    "$QSC" "${AUTH[@]}" -listLicenseKeys 2>&1 | hide

    # the catalogue depends on which licences are active, so fetch it AFTER
    # activation (fetching it first leaves out the target packages)
    echo "-- fetching the SDP 8.0 package catalogue for the activated licence"
    # note: the mirror takes the short baseline name (qnx800), the install the package id
    "$QSC" "${AUTH[@]}" -mirrorBaseline qnx800 2>&1 | hide | tail -6
    "$QSC" "${AUTH[@]}" -listAccessible 2>&1 | grep -c 'com.qnx.qnx800' | sed 's/^/   accessible qnx800 packages: /'

    echo "-- installing $BASE into $SDP (this is the long download)"
    "$QSC" "${AUTH[@]}" -installBaseline "$BASE" -destination "$SDP" 2>&1 | hide
    unset QPASS AUTH
    [ -f "$SDP/qnxsdp-env.sh" ] || { echo "SDP install did not complete: see messages above"; exit 1; }
fi

# shellcheck disable=SC1091
source "$SDP/qnxsdp-env.sh" > /dev/null
echo "QNX_HOST=$QNX_HOST"
echo "qcc: $(qcc -V 2>&1 | head -3 | tr '\n' ' ')"

# --------------------------------------------------------- 2. build Nadi --
step "2/4 build Nadi with qcc for x86_64 QNX"
make -C "$REPO" TARGET=qnx ARCH=x86_64 2>&1 | tee "$REPO/docs/qnx_build_log.txt"
if [ ! -x "$REPO/build-qnx-x86_64/nadi_twin" ]; then
    echo "BUILD FAILED. The compiler errors are in docs/qnx_build_log.txt."
    exit 2
fi
file "$REPO/build-qnx-x86_64/nadi_twin" || true

# --------------------------------------------- 3. VM, deploy and start --
step "3/4 QNX 8.0 virtual machine + deploy + start"
QNX_SDP="$SDP" bash "$REPO/qnx/qemu_demo.sh"

# --------------------------------------------------- 4. self-test on QNX --
step "4/4 self-test on QNX (about 3 minutes)"
IP=$(cd /root/nadi-vm && mkqnximage --getip)
SSH="sshpass -p root ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR root@$IP"
OUT=$REPO/docs/qnx_selftest.txt
{
  echo "Nadi on QNX 8.0 (QEMU x86_64 VM, $( [ -e /dev/kvm ] && echo KVM || echo no-KVM )), $(date -u +%FT%TZ)"
  $SSH "uname -a; pidin -p nadi_twin -F '%a %b %N %p %J %B' 2>/dev/null; pidin | grep nadi"
  sleep 70
  echo "== healthy";                $SSH "cat /dev/nadi/health"
  $SSH "echo 'oil_filter_clog 90' > /dev/nadi/fault"
  sleep 35
  echo "== 35 s into oil-filter fault"; $SSH "cat /dev/nadi/health"
  $SSH "/data/nadi/bin/nadi_ctl chaos hog"; sleep 17
  echo "== after 15 s CPU hog in nadi_diag (SCHED_SPORADIC)"; $SSH "cat /dev/nadi/health; pidin | grep nadi_diag"
  $SSH "/data/nadi/bin/nadi_ctl chaos crash"; sleep 3
  $SSH "/data/nadi/bin/nadi_ctl chaos hang";  sleep 6
  echo "== after crash + hang";     $SSH "/data/nadi/bin/nadi_ctl"
  sleep 40
  echo "== end";                    $SSH "cat /dev/nadi/health; cat /tmp/nadi.log"
} 2>&1 | tee "$OUT"

echo
echo "DONE. Dashboard: http://localhost:8080/   Results: docs/qnx_selftest.txt"
