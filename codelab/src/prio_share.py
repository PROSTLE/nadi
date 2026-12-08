#!/usr/bin/env python3
"""
How much CPU time did a process get, and at which priorities?
Reads `traceprinter` output (a QNX kernel event trace as text).

    python3 prio_share.py trace.txt hog
"""
import re, sys
from collections import defaultdict

text, name = sys.argv[1], sys.argv[2]
ev = re.compile(r"^t:0x([0-9a-f]+)\s+CPU:(\d+)\s+(\S+)\s*:(\S+)\s*(.*)$")
kv = re.compile(r"(\w+):(\S+)")
pids, running, share = set(), {}, defaultdict(int)
boosts = 0
for line in open(text, errors="replace"):
    m = ev.match(line)
    if not m:
        continue
    t, cpu, cls, what, rest = int(m[1], 16), int(m[2]), m[3], m[4], m[5]
    a = dict(kv.findall(rest))
    if cls == "PROCESS" and what == "PROCCREATE_NAME" and a.get("name", "").endswith("/" + name):
        pids.add(int(a["pid"]))
    if cls == "THREAD" and what == "THRUNNING":
        prev = running.get(cpu)
        if prev and prev[1] in pids:
            share[prev[2]] += t - prev[0]
        running[cpu] = (t, int(a["pid"]), int(a["priority"]))
    if cls == "COMM" and what == "SND_PULSE_EXE" and int(a.get("pid", -1)) in pids:
        boosts += 1
total = sum(share.values())
if not total:
    sys.exit(f"no CPU time found for a process named {name}")
print(f"{name}: CPU time by priority")
for prio, cyc in sorted(share.items(), reverse=True):
    print(f"  priority {prio:3d}: {100 * cyc / total:5.1f}%")
print(f"timer pulses delivered to {name}: {boosts}")
