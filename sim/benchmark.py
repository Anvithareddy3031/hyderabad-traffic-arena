"""Run every controller on every scenario with many seeds; export metrics + replays for the website."""
import os, sys, json, time
import numpy as np
from simulator import Network, Sim, DEC_DT, SCENARIOS
from controllers import FixedTimer, MaxPressure, load_agent

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "web", "data")
os.makedirs(OUT, exist_ok=True)
net = Network()
S = net.S
SEEDS = list(range(5000, 5010))
DURATION = 1800
rng = np.random.default_rng(0)

ctrls = {
    "fixed30": FixedTimer(30),
    "fixed60": FixedTimer(60),
    "maxpressure": MaxPressure(),
}
for kind in ("central", "marl"):
    p = os.path.join(ROOT, "models", f"{kind}.pt")
    if os.path.exists(p):
        ctrls[kind] = load_agent(kind, S, p)
LABELS = {"fixed30": "Fixed 30 s timer", "fixed60": "Fixed 60 s timer", "maxpressure": "Max-pressure (classic, non-ML)",
          "central": "Centralised AI brain", "marl": "Local AI per junction + neighbours"}


def run(ctrl, scenario, seed, record):
    sim = Sim(net, scenario, seed, DURATION, record=record)
    while sim.t < sim.T:
        a = ctrl.act(sim, 0.0) if hasattr(ctrl, "net") else ctrl.act(sim)
        for s in range(S):
            if a[s]:
                sim.switch(s)
        sim.run(DEC_DT)
    return sim


results = {}
for sc in SCENARIOS:
    results[sc] = {}
    replay_pack = {"scenario": sc, "label": SCENARIOS[sc]["label"], "duration": DURATION, "controllers": {}}
    for name, c in ctrls.items():
        t0 = time.time()
        ms = []
        for sd in SEEDS:
            rec = sd == SEEDS[0]
            sim = run(c, sc, sd, rec)
            m = sim.metrics()
            ms.append(m)
            if rec:
                replay_pack["controllers"][name] = {"label": LABELS[name], "metrics": m, "replay": sim.replay()}
        agg = {}
        for k in ms[0]:
            arr = np.array([m[k] for m in ms], dtype=float)
            agg[k] = {"mean": round(float(arr.mean()), 2), "std": round(float(arr.std()), 2), "min": round(float(arr.min()), 2),
                      "max": round(float(arr.max()), 2)}
        results[sc][name] = {"label": LABELS[name], "agg": agg, "runs": [m["avg_wait_s"] for m in ms]}
        print(sc, name, "avg wait", agg["avg_wait_s"]["mean"], "+-", agg["avg_wait_s"]["std"], f"{time.time()-t0:.0f}s", flush=True)
    json.dump(replay_pack, open(os.path.join(OUT, f"replay_{sc}.json"), "w"), separators=(",", ":"))

# network for the front-end
raw = net.raw
nodes = [{"id": n["id"], "lat": n["lat"], "lon": n["lon"], "kind": n["kind"], "signal": n["signal"],
          "sidx": net.sig_index.get(n["id"], -1)} for n in raw["nodes"]]
edges = [{"id": e["id"], "from": e["from"], "to": e["to"], "len": e["len"], "lanes": e["lanes"], "imp": e["imp"],
          "name": e["name"], "phase": e.get("phase", 0), "cap": net.e_cap[e["id"]], "speed": e["speed"], "geo": e["geo"]}
         for e in raw["edges"]]
json.dump({"nodes": nodes, "edges": edges, "landmarks": raw["landmarks"], "accident_edge": net.accident_edge,
           "stadium": net.stadium, "origin": raw["origin"], "S": S}, open(os.path.join(OUT, "network.json"), "w"), separators=(",", ":"))

training = {}
for kind in ("central", "marl"):
    p = os.path.join(ROOT, "models", f"{kind}_training.json")
    if os.path.exists(p):
        training[kind] = json.load(open(p))
summary = {"scenarios": {k: v["label"] for k, v in SCENARIOS.items()}, "controllers": LABELS, "seeds": len(SEEDS),
           "duration": DURATION, "results": results, "training": training, "signals": S,
           "junction_count": sum(1 for n in raw["nodes"] if n["kind"] == "junction"), "road_segments": len(edges)}
json.dump(summary, open(os.path.join(OUT, "results.json"), "w"), separators=(",", ":"))
print("export done")
