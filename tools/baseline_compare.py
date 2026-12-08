#!/usr/bin/env python3
"""
Physics twin vs a learned model vs redline, on the same missions.

    tools/baseline_compare.py build/nadi_baseline results/baseline

1. Fit two learned models on 300 healthy fleet flights (seeds 300000+):
   ridge regression and a small neural network (17-64-8, tanh, Adam), from
   the pilot inputs (and low-pass copies) to each sensor.
2. Fly the training missions (seeds 100000+, 704 of them) and the test
   missions (seeds 1..1000, the same ones as the main scoreboard) with all
   three monitors.
3. Detection: false alerts on healthy flights, faults detected, delay after
   onset, warning before the redline. Also at MATCHED false-alert rates: the
   learned monitor's threshold is raised until it false-alerts no more often
   than the twin on the training flights, then both are scored on the test set.
4. Diagnosis: the same softmax classifier (tools/train_classifier.py) trained
   on each monitor's features (twin residuals / learned-model residuals / raw
   sensor readings), scored at the alert and 30 s later.
"""
import json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from train_classifier import train, FAULTS  # noqa: E402

exe, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
NM = [1.0, 1.5, 2.0, 3.0, 5.0, 8.0]
CH = ["rpm", "map", "egt", "cht", "oilt", "oilp", "ff", "vib"]


def run_chunks(mode, seed0, n, tag, extra, chunk=128):
    """chunks start at multiples of 8 so fault = index % 8 matches nadi_eval"""
    jobs = []
    for k, start in enumerate(range(0, n, chunk)):
        m = min(chunk, n - start)
        o = f"{out}/.{tag}_{k}.csv"
        r = f"{out}/.{tag}_{k}_runs.csv"
        for f in (o, r):
            if os.path.exists(f):
                os.remove(f)
        cmd = [exe, "-m", mode, "-n", str(m), "-s", str(seed0 + start), "-o", o] + extra
        if mode == "eval":
            cmd += ["-r", r]
        jobs.append((cmd, o, r))
    with ThreadPoolExecutor(max_workers=os.cpu_count() or 4) as ex:
        list(ex.map(lambda j: subprocess.run(j[0], check=True), jobs))
    return jobs


# ---------------------------------------------------------------- 1. fit --
print("fitting the learned model on 300 healthy flights ...", flush=True)
jobs = run_chunks("fit", 300000, 300, "fit", [])
parts = []
for i, (_, o, _) in enumerate(jobs):
    parts.append(np.loadtxt(o, delimiter=",", skiprows=1))
D = np.vstack(parts)
seeds = D[:, 0]
X, Y = D[:, 2:2 + 17], D[:, 2 + 17:]
held = seeds >= 300000 + 240
Wr = []
fitq = {}
for c in range(8):
    A = X[~held]
    lam = 1e-3 * len(A)
    w = np.linalg.solve(A.T @ A + lam * np.eye(A.shape[1]), A.T @ Y[~held, c])
    Wr.append(w)
    e = X[held] @ w - Y[held, c]
    fitq[CH[c]] = {"rmse_heldout": float(np.sqrt(np.mean(e ** 2))),
                   "r2_heldout": float(1 - np.var(e) / np.var(Y[held, c]))}
np.savetxt(f"{out}/ridge.txt", np.array(Wr))
for j in jobs:
    os.remove(j[1])

# the neural network: standardised inputs and targets, one tanh hidden layer
print("training the neural network ...", flush=True)
NH = 64
xm, xs = X[~held].mean(0), X[~held].std(0) + 1e-6
xm[0], xs[0] = 0.0, 1.0                       # the constant column
ym, ys = Y[~held].mean(0), Y[~held].std(0) + 1e-9
Xn, Yn = (X - xm) / xs, (Y - ym) / ys
rng = np.random.default_rng(1)
W1 = rng.normal(0, 1 / np.sqrt(X.shape[1]), (NH, X.shape[1])); B1 = np.zeros(NH)
W2 = rng.normal(0, 1 / np.sqrt(NH), (8, NH)); B2 = np.zeros(8)
P = [W1, B1, W2, B2]
M = [np.zeros_like(p) for p in P]; V = [np.zeros_like(p) for p in P]
tr_idx = np.where(~held)[0]
step = 0
for ep in range(25):
    rng.shuffle(tr_idx)
    for k in range(0, len(tr_idx), 512):
        b = tr_idx[k:k + 512]
        H = np.tanh(Xn[b] @ W1.T + B1)
        E = H @ W2.T + B2 - Yn[b]
        g2 = E.T @ H / len(b); gb2 = E.mean(0)
        dH = (E @ W2) * (1 - H ** 2)
        g1 = dH.T @ Xn[b] / len(b); gb1 = dH.mean(0)
        step += 1
        for p, g, m_, v_ in zip(P, [g1, gb1, g2, gb2], M, V):
            m_ *= 0.9; m_ += 0.1 * g
            v_ *= 0.999; v_ += 0.001 * g * g
            p -= 2e-3 * (m_ / (1 - 0.9 ** step)) / (np.sqrt(v_ / (1 - 0.999 ** step)) + 1e-8)
Hh = np.tanh(Xn[held] @ W1.T + B1)
Eh = (Hh @ W2.T + B2) * ys + ym - Y[held]
fitq_mlp = {CH[c]: {"rmse_heldout": float(np.sqrt(np.mean(Eh[:, c] ** 2))),
                    "r2_heldout": float(1 - np.var(Eh[:, c]) / np.var(Y[held, c]))} for c in range(8)}
with open(f"{out}/mlp.txt", "w") as f:
    for arr in [xm, xs, W1, B1, W2, B2, ym, ys]:
        f.write(" ".join(f"{v:.9g}" for v in np.ravel(arr)) + "\n")

# --------------------------------------------------------- 2. missions --
def fly(seed0, n, tag):
    jobs = run_chunks("eval", seed0, n, tag, ["-w", f"{out}/ridge.txt", "-W", f"{out}/mlp.txt", "-t", tag])
    rows, runs = [], []
    for _, o, r in jobs:
        rows += open(o).read().splitlines()
        runs += open(r).read().splitlines()
        os.remove(o); os.remove(r)
    return rows, runs

print("flying 704 training missions ...", flush=True)
tr_rows, tr_runs = fly(100000, 704, "train")
print("flying 1000 test missions (seeds 1..1000) ...", flush=True)
te_rows, te_runs = fly(1, 1000, "test")
with open(f"{out}/runs_test.csv", "w") as f:
    f.write("set,seed,fault,onset_s,monitor,max_score_before_onset," + ",".join(f"first_t_at_{m}x" for m in NM) + "\n")
    f.write("\n".join(te_runs) + "\n")


def parse_runs(lines):
    R = []
    for l in lines:
        p = l.split(",")
        R.append({"seed": int(p[1]), "fault": p[2], "onset": float(p[3]), "mon": p[4],
                  "pre": float(p[5]), "first": [float(v) for v in p[6:6 + len(NM)]]})
    return R


TR, TE = parse_runs(tr_runs), parse_runs(te_runs)


def detect_stats(R, mon, mi):
    rs = [r for r in R if r["mon"] == mon]
    healthy = [r for r in rs if r["fault"] == "none"]
    faulty = [r for r in rs if r["fault"] != "none"]
    fa = sum(r["pre"] >= NM[mi] for r in healthy) if mon != "redline" else sum(r["pre"] > 0 for r in healthy)
    early = sum(r["pre"] >= NM[mi] for r in faulty) if mon != "redline" else sum(r["pre"] > 0 for r in faulty)
    det = [r for r in faulty if r["first"][mi] >= 0 and (r["pre"] < NM[mi] if mon != "redline" else r["pre"] == 0)]
    delay = [r["first"][mi] - r["onset"] for r in det]
    return {"healthy": len(healthy), "false_alerts": fa, "fault_flights": len(faulty), "early": early,
            "detected": len(det), "median_delay_s": float(np.median(delay)) if delay else None,
            "by_fault": {f: sum(1 for r in det if r["fault"] == f) for f in FAULTS[1:]}}, det


res = {"learned_model_fit": {"ridge": fitq, "mlp": fitq_mlp}, "thresholds": NM}
# default thresholds
twin_d, twin_det = detect_stats(TE, "twin", 0)
red_d, red_det = detect_stats(TE, "redline", 0)
# matched false-alert rate: each learned monitor's threshold is raised until
# it false-alerts no more often than the twin, on the TRAINING flights only
fa_twin_tr = detect_stats(TR, "twin", 0)[0]
target = fa_twin_tr["false_alerts"] / max(fa_twin_tr["healthy"], 1)
learned = {}
for mon in ["learned", "mlp"]:
    d0, det0 = detect_stats(TE, mon, 0)
    mi, matched = len(NM) - 1, False
    for i in range(len(NM)):
        s_ = detect_stats(TR, mon, i)[0]
        if s_["false_alerts"] / max(s_["healthy"], 1) <= target:
            mi, matched = i, True
            break
    dm_, detm = detect_stats(TE, mon, mi)
    learned[mon] = (d0, det0, dm_, detm, mi, matched)

# lead over redline, engine faults (sensor drift excluded: redline never sees it as an engine fault)
red_first = {r["seed"]: r["first"][0] for r in TE if r["mon"] == "redline"}


def lead(det):
    L = [red_first[r["seed"]] - r["first_idx"] for r in det
         if r["fault"] != "egt_sensor_drift" and red_first.get(r["seed"], -1) >= 0]
    return float(np.median(L)) if L else None


for r in twin_det: r["first_idx"] = r["first"][0]
twin_d["median_lead_over_redline_s"] = lead(twin_det)
res["detection"] = {"twin": twin_d, "redline": red_d}
for mon, (d0, det0, dm_, detm, mi, matched) in learned.items():
    for r in det0: r["first_idx"] = r["first"][0]
    for r in detm: r["first_idx"] = r["first"][mi]
    d0["median_lead_over_redline_s"] = lead(det0)
    dm_["median_lead_over_redline_s"] = lead(detm)
    res["detection"][mon] = d0
    res["detection"][mon + "_raised_threshold"] = dict(dm_, threshold=NM[mi], matched_twin_false_alert_rate=matched)

# ---------------------------------------------------------- 3. diagnosis --
def feat(rows):
    out_ = {}
    for l in rows:
        p = l.split(",")
        key = p[3]
        out_.setdefault(key, []).append((p[0], int(p[1]), int(p[2]), int(p[4]), [float(v) for v in p[5:]]))
    return out_


Ftr, Fte = feat(tr_rows), feat(te_rows)
diag = {}
for pipe in ["twin", "learned", "mlp", "raw"]:
    tr = Ftr.get(pipe, [])
    te = Fte.get(pipe, [])
    if not tr or not te:
        continue
    Xt = np.array([r[4] for r in tr]); yt = np.array([r[2] for r in tr])
    W, b = train(Xt, yt)
    acc = {}
    for dt in (0, 30):
        pts = [r for r in te if r[3] == dt]
        if not pts:
            continue
        Xe = np.array([r[4] for r in pts]); ye = np.array([r[2] for r in pts])
        pr = np.argmax(Xe @ W.T + b, axis=1)
        acc[f"at_alert_plus_{dt}s"] = {"missions": len(pts), "correct": int(np.sum(pr == ye)),
                                        "accuracy": float(np.mean(pr == ye))}
    diag[pipe] = acc
res["diagnosis"] = diag
json.dump(res, open(f"{out}/summary.json", "w"), indent=1)

# ----------------------------------------------------------- report --
def pct(a, b):
    return f"{a}/{b} ({100 * a / b:.1f}%)" if b else "-"


L = []
L.append("# Physics twin vs learned model vs redline\n")
L.append("Same 1,000 test missions (seeds 1..1000) for every monitor. The learned models map the same pilot inputs "
         "(plus low-pass copies) to each sensor and were trained on 300 healthy flights of 300 different engines: "
         "ridge regression, and a small neural network (17-64-8, tanh). Each replaces only the twin's prediction; "
         "everything after it (per-engine calibration, CUSUM, thresholds) is identical. "
         "Generated by `make baseline` (tools/baseline_compare.py).\n")
L.append("## Detection\n")
L.append("| Monitor | False alerts, healthy flights | Alerts before the fault began | Faults detected | Median delay after onset | Median warning before redline |")
L.append("|---|---|---|---|---|---|")
rows_ = [("Nadi physics twin", twin_d)]
for mon, label in [("learned", "Ridge regression"), ("mlp", "Neural network")]:
    d0, _, dm_, _, mi, matched = learned[mon]
    rows_.append((f"{label}, same threshold", d0))
    if mi > 0:
        note = "false alerts matched on training flights" if matched else "highest tried: never reached the twin's false-alert rate"
        rows_.append((f"{label}, threshold x{NM[mi]:g} ({note})", dm_))
rows_.append(("Redline (fixed limits)", red_d))
for name, d in rows_:
    md = f"{d['median_delay_s']:.0f} s" if d.get("median_delay_s") is not None else "-"
    ml = d.get("median_lead_over_redline_s")
    ml = f"{ml / 60:.1f} min" if ml is not None else "-"
    L.append(f"| {name} | {pct(d['false_alerts'], d['healthy'])} | {d['early']} | {pct(d['detected'], d['fault_flights'])} | {md} | {ml} |")
L.append("\nFaults detected, per fault type:\n")
L.append("| Fault | " + " | ".join(n for n, _ in rows_) + " |")
L.append("|---|" + "---|" * len(rows_))
for f in FAULTS[1:]:
    L.append(f"| {f} | " + " | ".join(str(d["by_fault"][f]) for _, d in rows_) + " |")
L.append("\n## Diagnosis (which fault is it)\n")
L.append("The same softmax classifier, trained on each pipeline's own features from the 704 training missions, scored on the test missions where that pipeline alerted. `raw` uses the twin's alert times but no model: this engine's readings standardised by its own calibration window.\n")
L.append("| Features | Correct at alert | Correct 30 s later |")
L.append("|---|---|---|")
for pipe, label in [("twin", "Twin residuals (Nadi)"), ("learned", "Ridge-model residuals"), ("mlp", "Neural-network residuals"), ("raw", "Raw sensor readings")]:
    if pipe not in diag:
        continue
    a, b = diag[pipe].get("at_alert_plus_0s"), diag[pipe].get("at_alert_plus_30s")
    L.append(f"| {label} | {pct(a['correct'], a['missions']) if a else '-'} | {pct(b['correct'], b['missions']) if b else '-'} |")
L.append("\n## How well the learned models fit healthy flights\n")
L.append("Held-out healthy flights (60 of the 300, not used for training): RMSE per channel (R²).\n")
L.append("| Model | " + " | ".join(CH) + " |")
L.append("|---|" + "---|" * len(CH))
for label, q in [("Ridge", fitq), ("Neural network", fitq_mlp)]:
    L.append(f"| {label} | " + " | ".join(f"{q[c]['rmse_heldout']:.2f} ({q[c]['r2_heldout']:.3f})" for c in CH) + " |")
open(f"{out}/summary.md", "w").write("\n".join(L) + "\n")
print("\n".join(L))
