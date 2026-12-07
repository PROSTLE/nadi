#!/usr/bin/env python3
"""Turn results/test_runs.csv into web/data/scoreboard.json for the dashboard."""
import csv, json, sys, math

src = sys.argv[1] if len(sys.argv) > 1 else "results/test_runs.csv"
dst = sys.argv[2] if len(sys.argv) > 2 else "web/data/scoreboard.json"
runs = []
for r in csv.DictReader(open(src)):
    f = lambda k: None if r[k] in ("", "nan", "-1") or float(r[k]) < 0 else float(r[k])
    lead = r["lead_s"]
    runs.append({
        "seed": int(r["seed"]), "fault": r["fault"],
        "onset": f("onset_s"), "ramp": f("ramp_s"),
        "nadi": f("nadi_alert_s"), "redline": f("redline_s"),
        "lead": None if lead in ("", "nan") or math.isnan(float(lead)) else float(lead),
        "diag": r["diag_at_alert"], "sev": float(r["severity_at_alert"] or 0),
    })
json.dump({"source": src, "missions": len(runs), "runs": runs}, open(dst, "w"))
print("wrote", dst, len(runs), "missions")
