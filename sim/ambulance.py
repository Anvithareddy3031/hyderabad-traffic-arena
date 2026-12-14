"""Ambulance green corridor: A* finds the route, the signals ahead of the ambulance turn green.

Each trip is simulated twice on identical traffic, with and without priority. The other signals are
run by the trained per-junction agents. The ambulance queues like any vehicle (drivers moving aside
is not modelled), and priority still respects minimum green and the 3 s yellow.
"""
import heapq
import json
import math
import os

import numpy as np

from controllers import load_agent
from simulator import DEC_DT, Network, Sim

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
JUNCTION_S = 6    # same per-junction cost the simulator uses for routing
LOOKAHEAD = 3     # road segments ahead (including the current one) that get priority
DISPATCH = 600    # seconds into the run
DURATION = 1800


def search(net, start, goal, use_heuristic=True):
    """A* over junctions (plain Dijkstra when use_heuristic is False).

    The heuristic is straight-line distance at the fastest speed on the map, which never
    overestimates, so A* returns a route exactly as short as Dijkstra's.
    Returns (edge ids, cost in seconds, junctions expanded).
    """
    top = max(net.e_speed)
    gx, gy = net.nodes[goal]["x"], net.nodes[goal]["y"]

    def h(u):
        return math.hypot(net.nodes[u]["x"] - gx, net.nodes[u]["y"] - gy) / top if use_heuristic else 0.0

    best, via, closed = {start: 0.0}, {}, []
    frontier = [(h(start), 0.0, start)]
    seen = set()
    while frontier:
        _, cost, u = heapq.heappop(frontier)
        if u in seen:
            continue
        seen.add(u)
        closed.append(u)
        if u == goal:
            route = []
            while u != start:
                route.append(via[u])
                u = net.e_from[via[u]]
            return route[::-1], cost, closed
        for e in net.out_edges[u]:
            v = net.e_to[e]
            nc = cost + net.e_len[e] / net.e_speed[e] + JUNCTION_S
            if nc < best.get(v, 1e18):
                best[v], via[v] = nc, e
                heapq.heappush(frontier, (nc + h(v), nc, v))
    return None, math.inf, closed


def drive(net, agent, route, seed, priority, scenario="normal", finish=True):
    """Returns (ambulance travel seconds or None, average wait of all vehicles or None)."""
    sim = Sim(net, scenario, seed, DURATION)
    vid, arrived, held = None, None, set()
    while sim.t < sim.T:
        if sim.t == DISPATCH:
            vid = len(sim.v_route)
            sim.v_route.append(route)
            sim.v_idx.append(0)
            sim.v_arr.append(0)
            sim.v_t0.append(sim.t)
            sim.v_wait.append(0.0)
            sim.v_ff.append(0.0)
            sim.spawned += 1
            sim._enter(vid, route[0], sim.t)
        held = set()
        if priority and vid is not None and arrived is None:
            for e in route[sim.v_idx[vid]: sim.v_idx[vid] + LOOKAHEAD]:
                s = net.sig_index.get(net.e_to[e])
                if s is None or s in held:  # a nearer segment already claimed this junction
                    continue
                held.add(s)
                if sim.phase[s] != net.e_phase[e]:
                    sim.switch(s)
        if sim.t % DEC_DT == 0:
            for s, a in enumerate(agent.act(sim, 0.0)):
                if a and s not in held:
                    sim.switch(s)
        sim.step()
        if vid is not None and arrived is None and vid not in sim.q[route[sim.v_idx[vid]]]:
            arrived = sim.t - DISPATCH
            if not finish:
                return arrived, None
    return arrived, sim.metrics()["avg_wait_s"]


def pick_trips(net, count, rng, min_signals=5):
    """Random junction-to-junction trips that cross at least `min_signals` signals."""
    trips = []
    while len(trips) < count:
        a, b = (int(x) for x in rng.choice(net.N, 2, replace=False))
        route, cost, _ = search(net, a, b)
        if route and sum(net.e_to[e] in net.sig_index for e in route) >= min_signals:
            trips.append({"from": a, "to": b, "route": route, "free_flow_s": round(cost - JUNCTION_S * len(route), 1)})
    return trips


def search_stats(net, pairs=2000, seed=1):
    rng = np.random.default_rng(seed)
    a_star, dijkstra, n = 0, 0, 0
    while n < pairs:
        a, b = (int(x) for x in rng.choice(net.N, 2, replace=False))
        r1, c1, closed1 = search(net, a, b)
        r2, c2, closed2 = search(net, a, b, use_heuristic=False)
        if r2 is None:
            continue
        assert abs(c1 - c2) < 1e-6, f"A* route is longer than Dijkstra's for {a}->{b}"
        a_star, dijkstra, n = a_star + len(closed1), dijkstra + len(closed2), n + 1
    return {"pairs": n, "astar_expanded": round(a_star / n, 1), "dijkstra_expanded": round(dijkstra / n, 1),
            "saved_pct": round(100 * (1 - a_star / dijkstra), 1)}


def main():
    net = Network()
    agent = load_agent("marl", net.S, os.path.join(ROOT, "models", "marl.pt"))
    out = {"search": search_stats(net), "scenarios": {}}
    print("search", out["search"], flush=True)
    trips = pick_trips(net, 12, np.random.default_rng(7))
    for sc in ("normal", "evening"):
        rows = []
        for seed in (6000, 6001, 6002):
            for i, trip in enumerate(trips):
                plain, wait0 = drive(net, agent, trip["route"], seed, False, sc)
                green, wait1 = drive(net, agent, trip["route"], seed, True, sc)
                assert plain is not None and green is not None, "ambulance did not arrive"
                rows.append({"trip": i, "seed": seed, "plain_s": plain, "priority_s": green,
                             "free_flow_s": trip["free_flow_s"], "wait_plain": wait0, "wait_priority": wait1})
            print(sc, seed, "done", flush=True)
        mean = {k: round(float(np.mean([r[k] for r in rows])), 2)
                for k in ("plain_s", "priority_s", "free_flow_s", "wait_plain", "wait_priority")}
        mean["runs"] = len(rows)
        mean["faster"] = sum(r["priority_s"] < r["plain_s"] for r in rows)
        mean["slower"] = sum(r["priority_s"] > r["plain_s"] for r in rows)
        mean["saved_pct"] = round(100 * (1 - mean["priority_s"] / mean["plain_s"]), 1)
        out["scenarios"][sc] = {"mean": mean, "rows": rows}
        print(sc, mean, flush=True)
    json.dump(out, open(os.path.join(ROOT, "web", "data", "ambulance.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
