#!/bin/bash
# A/B: twin pinned to its own CPU vs free to run anywhere, both during a diag hog
cd /mnt/c/Lang/Hek/nadi
IP=172.31.1.42
SSH="sshpass -p root ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR root@$IP"
for mode in off on; do
  $SSH "slay -f nadi_super nadi_engine nadi_twin nadi_diag nadi_bridge 2>/dev/null; sleep 1; cd /data/nadi && (./bin/nadi_super -d web -a $mode > /tmp/nadi.log 2>&1 &); sleep 2; head -1 /tmp/nadi.log"
  sleep 20
  NADI_KT_OUT=results/kernel_trace/affinity_$mode qnx/kernel_trace.sh 8 2>&1 | grep -E 'twin|diag at|CPU time|nadi_' 
  sleep 18
done
