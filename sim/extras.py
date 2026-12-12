"""Extra analysis for the website: demand stress test, sensor-failure test, paired statistics.

Output: web/data/extras.json
"""
import os, sys, json, time
import numpy as np
from scipy import stats
from simulator import Network, Sim, DEC_DT
from controllers import FixedTimer, MaxPressure, load_agent

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "web", "data", "extras.json")
net = Network()
S = net.S
DURATION = 1800
SEEDS = list(range(6000, 6005))          # unseen: training used 1000+, benchmark used 5000-5009

ctrls = {"fixed30": FixedTimer(30), "fixed60": FixedTimer(60), "maxpressure": MaxPressure()}
for kind in ("central", "marl"):
    ctrls[kind] = load_agent(kind, S, os.path.join(ROOT, "models", f"{kind}.pt"))
fallback = FixedTimer(30)


def act(c, sim):
    return c.act(sim, 0.0) if hasattr(c, "net") else c.act(sim)


def run(name, scenario, seed, rate_mult=1.0, dead_frac=0.0):
    """dead_frac: share of signals whose detectors/cameras have failed. They see nothing (zeros) and fall back to a
    30 s fixed timer, while the rest keep using the controller."""
    c = ctrls[name]
    sim = Sim(net, scenario, seed, DURATION, rate=1.8 * rate_mult)
    dead = np.zeros(S, dtype=bool)
    if dead_frac > 0:
        r = np.random.default_rng(seed + 17)
        dead[r.choice(S, int(round(S * dead_frac)), replace=False)] = True
        orig = sim.local_obs

        def masked(qs=None, _o=orig):
            o = _o(qs).copy()
            o[dead] = 0.0
            return o
        sim.local_obs = masked
    while sim.t < sim.T:
        a = act(c, sim)
        if dead.any():
            a = np.where(dead, fallback.act(sim), a)
        for s in range(S):
            if a[s]:
                sim.switch(s)
        sim.run(DEC_DT)
    m = sim.metrics()
    return m["avg_wait_s"]


def ms(vals):
    v = np.array(vals, float)
    return {"mean": round(float(v.mean()), 1), "std": round(float(v.std()), 1)}


out = {"seeds": len(SEEDS), "duration": DURATION}
t0 = time.time()

# 1. demand stress test (normal-day profile at different overall demand levels)
levels = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0]
sweep = {"levels": levels, "scenario": "normal", "series": {}}
for name in ctrls:
    sweep["series"][name] = []
    for lv in levels:
        w = [run(name, "normal", sd, rate_mult=lv) for sd in SEEDS]
        sweep["series"][name].append(ms(w))
    print("sweep", name, [x["mean"] for x in sweep["series"][name]], f"{time.time()-t0:.0f}s", flush=True)
out["demand_sweep"] = sweep

# 2. sensor-failure test
fracs = [0.0, 0.1, 0.25, 0.5, 0.75]
fail = {"fractions": fracs, "scenario": "normal", "series": {}}
for name in ("maxpressure", "central", "marl"):
    fail["series"][name] = []
    for f in fracs:
        w = [run(name, "normal", sd, dead_frac=f) for sd in SEEDS]
        fail["series"][name].append(ms(w))
    print("fail", name, [x["mean"] for x in fail["series"][name]], f"{time.time()-t0:.0f}s", flush=True)
fail["fixed30"] = ms([run("fixed30", "normal", sd) for sd in SEEDS])
out["sensor_failure"] = fail

# 3. paired statistics from the main benchmark (10 seeds x 6 scenarios)
res = json.load(open(os.path.join(ROOT, "web", "data", "results.json"), encoding="utf-8"))["results"]
pairs = [("marl", "fixed30"), ("marl", "maxpressure"), ("marl", "central"), ("central", "fixed30"), ("maxpressure", "fixed30")]
paired = {}
for a, b in pairs:
    paired[f"{a}_vs_{b}"] = {}
    for sc, r in res.items():
        x, y = np.array(r[a]["runs"]), np.array(r[b]["runs"])
        d = (y - x)                              # seconds saved by a relative to b (positive = a better)
        n = len(d)
        sem = d.std(ddof=1) / np.sqrt(n)
        tcrit = stats.t.ppf(0.975, n - 1)
        pct = d / y * 100
        t_p = stats.ttest_rel(y, x).pvalue
        paired[f"{a}_vs_{b}"][sc] = {
            "mean_saved_s": round(float(d.mean()), 1), "ci_lo": round(float(d.mean() - tcrit * sem), 1),
            "ci_hi": round(float(d.mean() + tcrit * sem), 1), "mean_saved_pct": round(float(pct.mean()), 1),
            "wins": int((d > 0).sum()), "n": n, "p": float(t_p)}
out["paired"] = paired
json.dump(out, open(OUT, "w"), separators=(",", ":"))
print("done", f"{time.time()-t0:.0f}s")
