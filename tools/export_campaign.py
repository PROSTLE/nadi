#!/usr/bin/env python3
"""Summarise the test campaign CSVs into web/data/campaign.json for the dashboard.

  python3 tools/export_campaign.py results/campaign/missions_1000.csv \
      results/campaign/healthy_500.csv web/data/campaign.json
"""
import csv, json, math, sys

FAULTS = ["oil_filter_clog", "turbo_degradation", "wastegate_stuck", "induction_leak",
          "ignition_misfire", "coolant_loss", "egt_sensor_drift"]


def rows(path):
    with open(path) as f:
        return list(csv.DictReader(f))


def num(x):
    try:
        v = float(x)
        return None if math.isnan(v) or v < 0 else v
    except (TypeError, ValueError):
        return None


def main(mission_csv, healthy_csv, out):
    m = rows(mission_csv)
    h = rows(healthy_csv)
    faults = []
    for f in FAULTS:
        r = [x for x in m if x["fault"] == f]
        det = [x for x in r if num(x["nadi_alert_s"]) is not None and float(x["nadi_alert_s"]) >= float(x["onset_s"])]
        leads = []
        for x in det:
            a, rl = num(x["nadi_alert_s"]), num(x["redline_s"])
            if a is not None and rl is not None and rl >= a:
                leads.append(rl - a)
        leads.sort()
        correct = sum(1 for x in det if x["diag_at_alert"] == f)
        faults.append({
            "fault": f, "n": len(r), "detected": len(det), "diag_correct": correct,
            "redline_fired": sum(1 for x in r if num(x["redline_s"]) is not None),
            "leads": [round(v, 1) for v in leads],
            "median": leads[len(leads) // 2] if leads else None,
        })
    healthy_m = [x for x in m if x["fault"] == "none"]
    hf = len(h) + len(healthy_m)
    false_alerts = sum(1 for x in h + healthy_m if num(x["nadi_alert_s"]) is not None)
    out_obj = {
        "missions": len(m) + len(h), "fault_missions": sum(x["n"] for x in faults),
        "healthy_flights": hf, "healthy_hours": round(hf * 0.5),
        "false_alerts": false_alerts,
        "sources": [mission_csv, healthy_csv], "faults": faults,
    }
    with open(out, "w") as f:
        json.dump(out_obj, f, separators=(",", ":"))
    print(f"{out}: {out_obj['missions']} flights, {out_obj['false_alerts']} false alerts in {hf} healthy flights")


if __name__ == "__main__":
    main(*sys.argv[1:4])
