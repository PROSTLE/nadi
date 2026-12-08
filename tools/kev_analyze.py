#!/usr/bin/env python3
"""
Read a QNX kernel event trace (traceprinter text) and check Nadi's real-time
claims against the kernel's own record of who ran, where, and at what priority.

    tools/kev_analyze.py nadi_hog.txt [app_trace.json]

From the kernel events it reports, for each Nadi process:
  - CPU time, the CPUs it ran on (checks the runmask), the priorities it ran at
    (for nadi_diag: time at 20 vs time at 5, i.e. the sporadic budget)
  - for nadi_twin: the period between timer pulses and the delay from
    "pulse delivered / thread READY" to "thread RUNNING" (scheduling latency)
  - the Nadi user events (TraceEvent) found in the trace
With app_trace.json (the dashboard's /api/trace captured at the same time) it
also compares the dashboard's numbers with the kernel's.
"""
import json, re, statistics, sys
from collections import defaultdict

if len(sys.argv) < 2:
    sys.exit(__doc__)

RE = re.compile(r"^t:0x([0-9a-f]+)\s+CPU:(\d+)\s+(\S+)\s*:(\S+)\s*(.*)$")
KV = re.compile(r"(\w+):(\S+)")

hz = None
pname = {}                    # pid -> short name
running = {}                  # cpu -> (t, pid, tid, prio)
cpu_time = defaultdict(float)                     # (pid) -> cycles
prio_time = defaultdict(lambda: defaultdict(float))   # pid -> prio -> cycles
cpus_seen = defaultdict(set)                      # pid -> cpus
ready_at = {}                 # (pid, tid) -> t READY
latency = defaultdict(list)   # pid -> cycles READY->RUNNING
pulse_t = defaultdict(list)   # pid -> t of SND_PULSE_EXE (timer pulse)
usr = defaultdict(int)
usr_str = []
t_first = t_last = None

def close(cpu, t):
    r = running.get(cpu)
    if r is None:
        return
    t0, pid, tid, prio = r
    d = t - t0
    if d > 0:
        cpu_time[pid] += d
        prio_time[pid][prio] += d

with open(sys.argv[1], errors="replace") as f:
    for line in f:
        if hz is None and "TRACE_CYCLES_PER_SEC" in line:
            hz = float(line.split("::")[1])
            continue
        m = RE.match(line)
        if not m:
            continue
        t = int(m.group(1), 16)
        cpu = int(m.group(2))
        cls, ev, rest = m.group(3), m.group(4), m.group(5)
        if t_first is None:
            t_first = t
        t_last = t
        if cls == "PROCESS" and ev == "PROCCREATE_NAME":
            kv = dict(KV.findall(rest))
            pname[int(kv["pid"])] = kv.get("name", "?").rsplit("/", 1)[-1]
        elif cls == "THREAD":
            kv = dict(KV.findall(rest))
            if "pid" not in kv:
                continue
            pid, tid = int(kv["pid"]), int(kv["tid"])
            prio = int(kv.get("priority", -1))
            if ev == "THRUNNING":
                close(cpu, t)
                running[cpu] = (t, pid, tid, prio)
                cpus_seen[pid].add(cpu)
                if (pid, tid) in ready_at:
                    d = t - ready_at.pop((pid, tid))
                    if tid == 1:
                        latency[pid].append(d)
            elif ev == "THREADY":
                ready_at[(pid, tid)] = t
        elif cls == "COMM" and ev == "SND_PULSE_EXE":
            kv = dict(KV.findall(rest))
            pulse_t[int(kv["pid"])].append(t)
        elif cls == "USREVENT":
            code = int(ev.split(":")[1]) if ":" in ev else -1
            usr[code] += 1
            if code == 1:
                s = re.search(r'STR:"([^"]*)"', rest)
                if s:
                    usr_str.append(s.group(1))

for c in list(running):
    close(c, t_last)

if not hz:
    sys.exit("no TRACE_CYCLES_PER_SEC in the header: is this traceprinter output?")
span = (t_last - t_first) / hz
us = lambda cyc: cyc / hz * 1e6
nadi = {pid: n for pid, n in pname.items() if n.startswith("nadi_")}
by_name = {n: pid for pid, n in nadi.items()}

print(f"Kernel trace: {span:.2f} s on {len(running)} CPUs ({hz / 1e9:.2f} GHz cycle counter)")
print(f"Nadi processes found: {', '.join(f'{n} (pid {p})' for p, n in sorted(nadi.items(), key=lambda x: x[1]))}")
print()
print(f"{'process':<13} {'CPU time':>9} {'share':>7}  {'CPUs':<6} priorities (share of its CPU time)")
for name in ["nadi_twin", "nadi_engine", "nadi_diag", "nadi_bridge", "nadi_super"]:
    pid = by_name.get(name)
    if pid is None:
        continue
    tot = cpu_time[pid]
    pr = ", ".join(f"{p}: {100 * v / tot:.1f}%" for p, v in sorted(prio_time[pid].items(), key=lambda x: -x[1]) if tot and v / tot > 0.001)
    print(f"{name:<13} {us(tot) / 1000:8.1f}ms {100 * tot / hz / span:6.1f}%  {','.join(map(str, sorted(cpus_seen[pid]))):<6} {pr}")

res = {"span_s": span}
tw = by_name.get("nadi_twin")
if tw is not None:
    p = [us(b - a) for a, b in zip(pulse_t[tw], pulse_t[tw][1:])]
    lat = [us(x) for x in latency[tw]]
    print()
    if p:
        print(f"twin timer pulses: {len(p) + 1}, period mean {statistics.mean(p):.1f} us, "
              f"min {min(p):.1f}, max {max(p):.1f}, worst |period-10 ms| {max(abs(x - 10000) for x in p):.1f} us")
        res["twin_period_us"] = {"n": len(p), "mean": statistics.mean(p), "min": min(p), "max": max(p)}
    if lat:
        lat.sort()
        print(f"twin READY->RUNNING latency: median {lat[len(lat) // 2]:.1f} us, p99 {lat[int(len(lat) * .99)]:.1f} us, max {lat[-1]:.1f} us (n={len(lat)})")
        res["twin_latency_us"] = {"median": lat[len(lat) // 2], "p99": lat[int(len(lat) * .99)], "max": lat[-1]}
    res["twin_cpus"] = sorted(cpus_seen[tw])
dg = by_name.get("nadi_diag")
if dg is not None and cpu_time[dg]:
    hi = sum(v for pr, v in prio_time[dg].items() if pr >= 20)
    print(f"diag at priority >= 20: {100 * hi / cpu_time[dg]:.1f}% of its CPU time "
          f"(sporadic budget 20 ms / 100 ms = 20%)")
    res["diag_hi_share"] = hi / cpu_time[dg]

print()
names = {1: "log line", 100: "twin loop", 110: "diag run", 111: "diag hog slice", 120: "restart", 130: "fault"}
print("Nadi user events in the kernel trace: " + ", ".join(f"{names.get(k, k)} x{v}" for k, v in sorted(usr.items())))
for s in usr_str[:8]:
    print(f"   log: {s}")

if len(sys.argv) > 2:
    a = json.load(open(sys.argv[2]))
    ev = a["ev"]
    hog = [e for e in ev if e[0] == 2 and e[2] == 1]
    if hog:
        hi = sum(e[4] for e in hog if e[1] >= 20)
        tot = sum(e[4] for e in hog)
        print()
        print(f"dashboard trace (same run): diag at priority >= 20 for {100 * hi / tot:.1f}% of its hog time")
        res["app_diag_hi_share"] = hi / tot
    tw_ev = sorted(e[3] for e in ev if e[0] == 1)
    if len(tw_ev) > 2:
        d = [b - a for a, b in zip(tw_ev, tw_ev[1:])]
        print(f"dashboard trace: twin period mean {statistics.mean(d):.1f} us, max {max(d)} us; "
              f"CPUs {sorted(set(e[6] for e in ev if e[0] == 1 and len(e) > 6))}")
json.dump(res, open(sys.argv[1].rsplit(".", 1)[0] + "_summary.json", "w"), indent=1)
