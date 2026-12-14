"""Run the fuzzy controller on the same scenarios and seeds as the main benchmark.

The other controllers' numbers are read from web/data/results.json, so every comparison is on
identical traffic. A fixed-30 run is repeated first to confirm the stored results still reproduce.
"""
import json
import os

import numpy as np

from controllers import FixedTimer
from fuzzy import FuzzyController
from simulator import DEC_DT, SCENARIOS, Network, Sim

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def run(net, ctrl, scenario, seed, duration):
    sim = Sim(net, scenario, seed, duration)
    while sim.t < sim.T:
        for s, a in enumerate(ctrl.act(sim)):
            if a:
                sim.switch(s)
        sim.run(DEC_DT)
    return sim.metrics()["avg_wait_s"]


def main():
    res = json.load(open(os.path.join(ROOT, "web", "data", "results.json"), encoding="utf-8"))
    net, duration, seeds = Network(), res["duration"], list(range(5000, 5000 + res["seeds"]))
    check, stored = run(net, FixedTimer(30), "normal", seeds[0], duration), res["results"]["normal"]["fixed30"]["runs"][0]
    assert abs(check - stored) < 0.01, f"stored results do not reproduce: {check} != {stored}"
    out = {"seeds": len(seeds), "scenarios": {}}
    for sc in SCENARIOS:
        runs = [run(net, FuzzyController(), sc, sd, duration) for sd in seeds]
        row = {"fuzzy": {"mean": round(float(np.mean(runs)), 2), "runs": runs}}
        for other in ("fixed30", "maxpressure", "marl"):
            o = res["results"][sc][other]["runs"]
            row[other] = {"mean": round(float(np.mean(o)), 2), "fuzzy_wins": int(sum(f < x for f, x in zip(runs, o)))}
        out["scenarios"][sc] = row
        print(sc, "fuzzy", row["fuzzy"]["mean"], {k: (v["mean"], v["fuzzy_wins"]) for k, v in row.items() if k != "fuzzy"}, flush=True)
    out["overall"] = {k: round(float(np.mean([r[k]["mean"] for r in out["scenarios"].values()])), 2)
                      for k in ("fixed30", "fuzzy", "maxpressure", "marl")}
    print("overall", out["overall"])
    json.dump(out, open(os.path.join(ROOT, "web", "data", "fuzzy.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
