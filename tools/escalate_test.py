#!/usr/bin/env python3
"""
Privilege-escalation test against a running Nadi.

The diagnosis process (the ML part: the most likely to be buggy or attacked)
is told to raise itself to SCHED_FIFO 62, above the sensor bus (55) and the
twin (60), and spin for 5 s. The test reports what the OS let it do and what
that did to the rest of the system, using the dashboard API only:

  - the priority it asked for and the priority it actually ran at
  - the longest gap between two sensor-bus (nadi_engine) frames
  - twin cycles that found no new sensor frame (stale)
  - the twin's worst period

    tools/escalate_test.py [http://127.0.0.1:8080] [-o result.json]
"""
import json, sys, time, urllib.request

base = "http://127.0.0.1:8080"
out = None
args = sys.argv[1:]
while args:
    a = args.pop(0)
    if a == "-o":
        out = args.pop(0)
    else:
        base = a.rstrip("/")


def get(path):
    with urllib.request.urlopen(base + path, timeout=10) as r:
        return json.load(r)


def post(path):
    req = urllib.request.Request(base + path, method="POST", data=b"")
    with urllib.request.urlopen(req, timeout=10) as r:
        return r.read()


s0 = get("/api/state")
head = get("/api/trace?since=0")["head"]
stale0, seq0 = s0["rt"]["stale"], s0["diag"].get("esc", {}).get("seq", 0)
t_start = time.time()
post("/api/chaos?cmd=escalate")

# Collect the trace while it runs. The bridge may itself be starved during the
# test (it shares a CPU with the diagnosis), so keep polling until it answers.
events, since = [], head
while time.time() - t_start < 9:
    try:
        d = get(f"/api/trace?since={since}")
        events += d["ev"]
        since = d["head"]
    except Exception:
        pass
    time.sleep(0.2)
s1 = get("/api/state")
esc = s1["diag"].get("esc", {})

eng = sorted(e[3] for e in events if e[0] == 0)
twin = sorted(e[3] for e in events if e[0] == 1)
gap_eng = max((b - a for a, b in zip(eng, eng[1:])), default=None)
per = [b - a for a, b in zip(twin, twin[1:])]
hog_prios = sorted({e[1] for e in events if e[0] == 2 and e[2] == 1})

res = {
    "os": s1.get("os"),
    "asked_priority": esc.get("req"),
    "ran_at_priority": esc.get("got"),
    "request_errno": esc.get("err"),
    "granted": esc.get("got", 0) >= esc.get("req", 99),
    "diag_priorities_while_spinning": hog_prios,
    "sensor_bus_longest_gap_ms": gap_eng / 1000 if gap_eng else None,
    "twin_stale_cycles": s1["rt"]["stale"] - stale0,
    "twin_worst_period_ms": max(per) / 1000 if per else None,
    "twin_cycles_seen": len(twin),
    "test_ran": esc.get("seq", 0) > seq0,
}
print(json.dumps(res, indent=1))
if out:
    json.dump(res, open(out, "w"), indent=1)
