#!/usr/bin/env python3
"""Chaos campaign: measure the twin's 10 ms loop while the diagnosis process is
hogged, hung and crashed, using the execution trace that every Nadi process
writes into shared memory (GET /api/trace).

  python3 tools/chaos_campaign.py [base_url] [out_prefix] [repeats]

Writes <out_prefix>.csv (one row per phase) and <out_prefix>.json, plus
web/data/trace_sample.json: ~8 s of the real trace around a CPU-hog test, which
the dashboard loops when it runs from a recording.
"""
import json, statistics, sys, time, urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8080"
OUT = sys.argv[2] if len(sys.argv) > 2 else "results/campaign/qnx_chaos"
REPEATS = int(sys.argv[3]) if len(sys.argv) > 3 else 3


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=10) as r:
        return json.loads(r.read())


def post(path):
    urllib.request.urlopen(urllib.request.Request(BASE + path, method="POST"), timeout=10).read()


class Tracer:
    """Polls /api/trace. Each event keeps the target's own timestamp (exact, used for
    periods) and a host-clock estimate (used only to cut phases), via one offset that is
    min-tracked because network delay can only make it larger."""
    def __init__(self):
        self.head = get("/api/trace?since=0")["head"]
        self.ev = []
        self.off = None

    def poll(self):
        d = get(f"/api/trace?since={self.head}")
        now = time.monotonic()
        o = now - d["now_us"] / 1e6
        self.off = o if self.off is None else min(self.off + 5e-5, o)
        self.head = d["head"]
        for who, prio, kind, st, du, aux in d["ev"]:
            self.ev.append((who, prio, kind, st / 1e6 + self.off, du / 1e6, aux, st / 1e6))

    def run(self, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            self.poll()
            time.sleep(0.2)


def twin_periods(ev, t0, t1):
    ts = sorted(e[6] for e in ev if e[0] == 1 and t0 <= e[3] <= t1)   # target clock
    return [(b - a) * 1000 for a, b in zip(ts, ts[1:])]


def stats(p):
    if not p:
        return dict(cycles=0, mean_ms=None, max_ms=None, p99_ms=None, jitter_max_us=None, late=0)
    s = sorted(p)
    return dict(cycles=len(p), mean_ms=round(statistics.mean(p), 4), max_ms=round(max(p), 4),
                p99_ms=round(s[int(0.99 * (len(s) - 1))], 4),
                jitter_max_us=round(max(abs(x - 10) for x in p) * 1000, 1),
                late=sum(1 for x in p if x > 15))


def main():
    st = get("/api/state")
    os_name = st.get("os")
    tr = Tracer()
    rows = []
    sample = None

    def phase(name, test, rep, seconds, cmd=None):
        nonlocal sample
        restarts0 = [p["restarts"] for p in get("/api/state")["procs"]]
        t0 = time.monotonic()
        if cmd:
            post(f"/api/chaos?cmd={cmd}")
        tr.run(seconds)
        t1 = time.monotonic()
        restarts1 = [p["restarts"] for p in get("/api/state")["procs"]]
        diag_slices = [e for e in tr.ev if e[0] == 2 and e[2] == 1 and t0 <= e[3] <= t1]
        hi = sum(e[4] for e in diag_slices if e[1] > 10)
        lo = sum(e[4] for e in diag_slices if e[1] <= 10)
        row = dict(test=test, repeat=rep, phase=name, seconds=round(t1 - t0, 1),
                   diag_restarts=restarts1[2] - restarts0[2],
                   diag_cpu_high_prio_s=round(hi, 2), diag_cpu_low_prio_s=round(lo, 2),
                   **stats(twin_periods(tr.ev, t0, t1)))
        rows.append(row)
        print(f"{test:9s} {rep} {name:8s} cycles={row['cycles']:5d} max={row['max_ms']} ms "
              f"jitter={row['jitter_max_us']} us late={row['late']} restarts={row['diag_restarts']}")
        if cmd == "hog" and sample is None:
            # keep ~8 s of trace that includes the start of the hog
            a, b = t0 - 2.0, t0 + 6.0
            evs = sorted((e for e in tr.ev if a <= e[3] <= b), key=lambda e: e[6])
            end = max(e[6] for e in evs)
            span = end - min(e[6] for e in evs)
            sample = {"os": os_name, "span_us": int(span * 1e6), "note": "recorded on the target during a CPU-hog test",
                      "ev": [[e[0], e[1], e[2], int((e[6] - end) * 1e6), int(e[4] * 1e6), e[5]] for e in evs]}
        tr.ev = [e for e in tr.ev if e[3] > time.monotonic() - 30]

    for rep in range(1, REPEATS + 1):
        phase("baseline", "baseline", rep, 10)
        phase("during", "cpu_hog", rep, 16, "hog")
        phase("after", "cpu_hog", rep, 5)
        phase("during", "hang", rep, 7, "hang")
        phase("after", "hang", rep, 5)
        phase("during", "crash", rep, 4, "crash")
        phase("after", "crash", rep, 5)

    keys = list(rows[0].keys())
    with open(OUT + ".csv", "w") as f:
        f.write(",".join(keys) + "\n")
        for r in rows:
            f.write(",".join("" if r[k] is None else str(r[k]) for k in keys) + "\n")
    summary = {"os": os_name, "repeats": REPEATS, "rows": rows}
    with open(OUT + ".json", "w") as f:
        json.dump(summary, f, indent=1)
    if sample:
        with open("web/data/trace_sample.json", "w") as f:
            json.dump(sample, f, separators=(",", ":"))
    print(f"wrote {OUT}.csv, {OUT}.json" + (", web/data/trace_sample.json" if sample else ""))


if __name__ == "__main__":
    main()
