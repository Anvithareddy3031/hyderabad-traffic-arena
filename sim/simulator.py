"""Fast mesoscopic traffic simulator on the real Hitech City - Gachibowli road graph.

Vehicles are individual agents with fixed shortest-time routes. Each directed edge is a FIFO
link with finite storage (spill-back), saturation-flow discharge only when its signal phase is
green, and a 3 s lost-time (yellow + all-red) whenever a signal switches.
"""
import json, os, math, heapq, collections
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
VEH_LEN = 7.5          # metres per queued vehicle
SAT_PER_LANE = 0.5     # veh/s/lane  (1800 veh/h/lane)
LOST = 3               # yellow + all-red seconds
MIN_GREEN = 8
DEC_DT = 5             # controller decision interval (s)
OBS_DIM = 8
NB_DIM = 5

SCENARIOS = {
    "normal":  {"label": "Normal day",         "mult": 1.00},
    "morning": {"label": "Morning rush",        "mult": 1.30},
    "evening": {"label": "Evening rush",        "mult": 1.30},
    "accident": {"label": "Accident on arterial", "mult": 1.10},
    "rain":    {"label": "Heavy rain",          "mult": 1.05},
    "event":   {"label": "Stadium event surge", "mult": 1.10},
}


def load_network(path=None):
    path = path or os.path.join(ROOT, "data", "network.json")
    return json.load(open(path, encoding="utf-8"))


class Network:
    def __init__(self, net=None):
        net = net or load_network()
        self.raw = net
        self.N = len(net["nodes"])
        self.E = len(net["edges"])
        self.nodes = net["nodes"]
        self.edges = net["edges"]
        self.e_from = [e["from"] for e in self.edges]
        self.e_to = [e["to"] for e in self.edges]
        self.e_len = [e["len"] for e in self.edges]
        self.e_lanes = [e["lanes"] for e in self.edges]
        self.e_speed = [e["speed"] for e in self.edges]
        self.e_phase = [e.get("phase", 0) for e in self.edges]
        self.e_cap = [max(3, int(e["len"] * e["lanes"] / VEH_LEN)) for e in self.edges]
        self.in_edges = [[] for _ in range(self.N)]
        self.out_edges = [[] for _ in range(self.N)]
        for e in self.edges:
            self.in_edges[e["to"]].append(e["id"])
            self.out_edges[e["from"]].append(e["id"])
        # signalised junctions: real junctions where at least two significant roads meet
        self.signals = []
        for n in self.nodes:
            ie = self.in_edges[n["id"]]
            sig = n["kind"] == "junction" and (sum(self.edges[i]["imp"] >= 2 for i in ie) >= 2 or n["deg"] >= 4)
            # need both phases populated
            if sig and len({self.e_phase[i] for i in ie}) < 2:
                sig = False
            n["signal"] = bool(sig)
            if sig:
                self.signals.append(n["id"])
        self.S = len(self.signals)
        self.sig_index = {nid: k for k, nid in enumerate(self.signals)}
        # neighbours (signalised nodes reachable via one edge, ignoring unsignalised hops)
        self.neigh = []
        for nid in self.signals:
            s = set()
            for e in self.in_edges[nid] + self.out_edges[nid]:
                other = self.e_from[e] if self.e_to[e] == nid else self.e_to[e]
                if other in self.sig_index:
                    s.add(self.sig_index[other])
            self.neigh.append(sorted(s))
        # routing: next-hop edge toward each destination (free-flow time + 6 s per junction)
        w = [self.e_len[i] / self.e_speed[i] + 6 for i in range(self.E)]
        self.nxt = [[-1] * self.N for _ in range(self.N)]  # nxt[dest][u] -> edge
        self.dist = [[1e9] * self.N for _ in range(self.N)]
        for d in range(self.N):
            dist = self.dist[d]
            dist[d] = 0
            pq = [(0, d)]
            while pq:
                du, u = heapq.heappop(pq)
                if du > dist[u]:
                    continue
                for ei in self.in_edges[u]:
                    v = self.e_from[ei]
                    nd = du + w[ei]
                    if nd < dist[v]:
                        dist[v] = nd
                        self.nxt[d][v] = ei
                        heapq.heappush(pq, (nd, v))
        self.gates = [n["id"] for n in self.nodes if n["kind"] == "gate"]
        lm = net["landmarks"]
        self.core = sorted({lm[k] for k in ("Cyber Towers", "Mindspace", "HITEC City", "Inorbit Mall", "Madhapur", "ISB")})
        self.stadium = lm["Gachibowli"]
        # accident edge: most important long edge near HITEC City
        hc = self.nodes[lm["HITEC City"]]
        cands = [e for e in self.edges if e["imp"] >= 2]
        self.accident_edge = min(cands, key=lambda e: (self.nodes[e["from"]]["x"] - hc["x"]) ** 2 + (self.nodes[e["from"]]["y"] - hc["y"]) ** 2)["id"]
        self.demand_cache = {}

    def od_weights(self, scenario):
        N = self.N
        ow = np.ones(N) * 0.2
        dw = np.ones(N) * 0.2
        for g in self.gates:
            ow[g] = 3.0
            dw[g] = 3.0
        for c in self.core:
            ow[c] += 1.2
            dw[c] += 1.2
        if scenario == "morning":
            for g in self.gates:
                ow[g] = 5.0
                dw[g] = 0.8
            for c in self.core:
                dw[c] += 4.0
                ow[c] = 0.3
        elif scenario == "evening":
            for g in self.gates:
                dw[g] = 5.0
                ow[g] = 0.8
            for c in self.core:
                ow[c] += 4.0
                dw[c] = 0.3
        elif scenario == "event":
            dw[self.stadium] += 6.0
        return ow / ow.sum(), dw / dw.sum()


class Sim:
    def __init__(self, network, scenario="normal", seed=0, duration=1800, record=False, rate=None):
        self.net = network
        self.scenario = scenario
        self.seed = seed
        self.T = duration
        self.record = record
        self.base_rate = rate if rate is not None else 1.8  # veh/s at multiplier 1.0 (peak of profile)
        self.reset()

    # ------------------------------------------------------------------ setup
    def reset(self):
        n = self.net
        self.rng = np.random.default_rng(self.seed * 7919 + 13)
        self.t = 0
        self.q = [collections.deque() for _ in range(n.E)]   # vehicle ids per edge
        self.tokens = [0.0] * n.E
        self.cap_factor = [1.0] * n.E
        self.speed_factor = 1.0
        self.sat_factor = 1.0
        self.phase = [0] * n.S
        self.timer = [0] * n.S
        self.yellow = [0] * n.S
        self.next_phase = [0] * n.S
        # vehicle data (parallel lists)
        self.v_route, self.v_idx, self.v_arr, self.v_t0, self.v_wait, self.v_ff = [], [], [], [], [], []
        self.v_rec = [] if self.record else None
        self.backlog = collections.defaultdict(collections.deque)
        self.spawned = 0
        self.completed = 0
        self.sum_travel = 0.0
        self.sum_delay = 0.0
        self.wait_vs = 0.0
        self.stops = 0
        self.dist_m = 0.0
        self.max_queue = 0
        self.series = []  # per 30 s: t, total queue, completed, in network
        self._last_completed = 0
        self.sig_log = [[[0, 0]] for _ in range(n.S)] if self.record else None
        self.ow, self.dw = n.od_weights(self.scenario)
        self.exit_wait_total = 0.0
        self.in_net = 0

    def demand_rate(self, t):
        m = SCENARIOS[self.scenario]["mult"]
        T = self.T
        x = t / T
        prof = 0.55 + 0.45 * math.sin(math.pi * min(1.0, x * 1.05)) ** 0.7  # ramp up, plateau, taper
        if self.scenario in ("morning", "evening"):
            prof = 0.45 + 0.55 * math.sin(math.pi * x) ** 0.8
        return self.base_rate * m * prof

    def _apply_events(self, t):
        n = self.net
        if self.scenario == "accident":
            a, b = 300, min(self.T - 300, 1300)
            ae = n.accident_edge
            self.cap_factor[ae] = 0.2 if a <= t < b else 1.0
        elif self.scenario == "rain":
            self.speed_factor = 0.72
            self.sat_factor = 0.8

    # ------------------------------------------------------------------ vehicle flow
    def _spawn(self, t):
        n = self.net
        k = self.rng.poisson(self.demand_rate(t))
        if k:
            os_ = self.rng.choice(n.N, size=k, p=self.ow)
            ds_ = self.rng.choice(n.N, size=k, p=self.dw)
            for o, d in zip(os_, ds_):
                o, d = int(o), int(d)
                if o == d or n.nxt[d][o] < 0:
                    continue
                self.backlog[o].append((d, t))
                self.spawned += 1
        # try insert backlog vehicles
        for o in list(self.backlog.keys()):
            bq = self.backlog[o]
            while bq:
                d, tc = bq[0]
                first = n.nxt[d][o]
                if len(self.q[first]) >= n.e_cap[first]:
                    break
                bq.popleft()
                route = [first]
                u = n.e_to[first]
                ff = n.e_len[first] / n.e_speed[first]
                while u != d:
                    e = n.nxt[d][u]
                    route.append(e)
                    ff += n.e_len[e] / n.e_speed[e]
                    u = n.e_to[e]
                vid = len(self.v_route)
                self.v_route.append(route)
                self.v_idx.append(0)
                self.v_arr.append(0)
                self.v_t0.append(tc)
                self.v_wait.append(float(t - tc))
                self.v_ff.append(ff)
                if self.record:
                    self.v_rec.append([tc])
                self._enter(vid, first, t)
            if not bq:
                del self.backlog[o]

    def _enter(self, vid, e, t):
        n = self.net
        spd = n.e_speed[e] * self.speed_factor
        self.v_arr[vid] = t + n.e_len[e] / spd
        if self.record:
            qp = min(len(self.q[e]), n.e_cap[e])
            self.v_rec[vid].extend([e, t, -1, qp])
        self.q[e].append(vid)

    def _green(self, e):
        n = self.net
        s = n.sig_index.get(n.e_to[e])
        if s is None:
            return True
        return self.yellow[s] == 0 and self.phase[s] == n.e_phase[e]

    def _discharge(self, t):
        n = self.net
        for e in range(n.E):
            dq = self.q[e]
            if not dq:
                self.tokens[e] = 0.0
                continue
            if not self._green(e):
                continue
            rate = n.e_lanes[e] * SAT_PER_LANE * self.cap_factor[e] * self.sat_factor
            tk = self.tokens[e] + rate
            if tk > 2.0:
                tk = 2.0
            while dq and tk >= 1.0:
                vid = dq[0]
                if self.v_arr[vid] > t:
                    break
                route = self.v_route[vid]
                idx = self.v_idx[vid]
                if idx + 1 >= len(route):  # reached destination
                    dq.popleft()
                    tk -= 1.0
                    w = t - self.v_arr[vid]
                    self.v_wait[vid] += w
                    if w > 1:
                        self.stops += 1
                    self.completed += 1
                    self.sum_travel += t - self.v_t0[vid]
                    self.dist_m += n.e_len[e]
                    if self.record:
                        r = self.v_rec[vid]
                        r[-2] = t
                        r.append(("end"))
                    continue
                ne = route[idx + 1]
                if len(self.q[ne]) >= n.e_cap[ne]:
                    break  # spill-back: blocked
                dq.popleft()
                tk -= 1.0
                w = t - self.v_arr[vid]
                self.v_wait[vid] += w
                if w > 1:
                    self.stops += 1
                self.dist_m += n.e_len[e]
                if self.record:
                    self.v_rec[vid][-2] = t
                self.v_idx[vid] = idx + 1
                self._enter(vid, ne, t)
            self.tokens[e] = tk

    def _signals_tick(self, t):
        for s in range(self.net.S):
            if self.yellow[s] > 0:
                self.yellow[s] -= 1
                if self.yellow[s] == 0:
                    self.phase[s] = self.next_phase[s]
                    self.timer[s] = 0
                    if self.record:
                        self.sig_log[s].append([t, self.phase[s]])
            else:
                self.timer[s] += 1

    def switch(self, s):
        """Request a phase change at signal index s; returns True if accepted."""
        if self.yellow[s] > 0 or self.timer[s] < MIN_GREEN:
            return False
        self.yellow[s] = LOST
        self.next_phase[s] = 1 - self.phase[s]
        if self.record:
            self.sig_log[s].append([self.t, -1])
        return True

    def step(self):
        t = self.t
        self._apply_events(t)
        self._spawn(t)
        self._discharge(t)
        self._signals_tick(t)
        # statistics
        tq = 0
        n = self.net
        for e in range(n.E):
            dq = self.q[e]
            if dq:
                c = 0
                for vid in dq:
                    if self.v_arr[vid] <= t:
                        c += 1
                    else:
                        break
                tq += c
        bl = sum(len(b) for b in self.backlog.values())
        self.wait_vs += tq + bl
        if tq + bl > self.max_queue:
            self.max_queue = tq + bl
        if t % 30 == 0:
            inn = sum(len(d) for d in self.q)
            self.series.append([t, tq + bl, self.completed - self._last_completed, inn])
            self._last_completed = self.completed
        self.t += 1

    def run(self, seconds):
        for _ in range(seconds):
            if self.t >= self.T:
                break
            self.step()

    # ------------------------------------------------------------------ observations
    def edge_queue(self, e):
        c = 0
        t = self.t
        for vid in self.q[e]:
            if self.v_arr[vid] <= t:
                c += 1
            else:
                break
        return c

    def queues(self):
        return [self.edge_queue(e) for e in range(self.net.E)]

    def local_obs(self, qs=None):
        """(S, OBS_DIM): [q_phase0, q_phase1, out_occupancy, phase0, phase1, timer/60, yellow, hold_pressure]"""
        n = self.net
        qs = qs if qs is not None else self.queues()
        out = np.zeros((n.S, OBS_DIM), dtype=np.float32)
        for k, nid in enumerate(n.signals):
            qp = [0.0, 0.0]
            cp = [1.0, 1.0]
            for e in n.in_edges[nid]:
                p = n.e_phase[e]
                qp[p] += qs[e]
                cp[p] += n.e_cap[e]
            occ = 0.0
            oe = n.out_edges[nid]
            for e in oe:
                occ += len(self.q[e]) / n.e_cap[e]
            occ /= max(1, len(oe))
            ph = self.phase[k]
            out[k] = (min(1, qp[0] / cp[0] * 2), min(1, qp[1] / cp[1] * 2), min(1, occ), 1.0 if ph == 0 else 0.0,
                      1.0 if ph == 1 else 0.0, min(self.timer[k], 90) / 60.0, 1.0 if self.yellow[k] else 0.0,
                      min(1, (qp[1 - ph] - qp[ph]) / 20.0 * 0.5 + 0.5))
        return out

    def neigh_obs(self, local):
        """(S, NB_DIM): mean neighbour [q0, q1, occ, phase0, count/4]"""
        n = self.net
        out = np.zeros((n.S, NB_DIM), dtype=np.float32)
        for k in range(n.S):
            nb = n.neigh[k]
            if nb:
                m = local[nb].mean(axis=0)
                out[k] = (m[0], m[1], m[2], m[3], len(nb) / 4.0)
        return out

    def pressure(self, qs=None):
        """Per-signal queue pressure (sum of waiting vehicles on incoming edges, normalised)."""
        n = self.net
        qs = qs if qs is not None else self.queues()
        out = np.zeros(n.S, dtype=np.float32)
        for k, nid in enumerate(n.signals):
            s = 0.0
            for e in n.in_edges[nid]:
                s += qs[e]
            out[k] = s
        return out

    # ------------------------------------------------------------------ results
    def metrics(self):
        n = self.net
        t = max(1, self.t)
        # open waits of vehicles still queued + in backlog
        open_wait = 0.0
        for e in range(n.E):
            for vid in self.q[e]:
                if self.v_arr[vid] <= self.t:
                    open_wait += self.t - self.v_arr[vid]
        for o, bq in self.backlog.items():
            for d, tc in bq:
                open_wait += self.t - tc
        total_wait = sum(self.v_wait) + open_wait
        sp = max(1, self.spawned)
        idle = self.wait_vs
        dist_km = self.dist_m / 1000.0
        co2_kg = (idle * 0.40 + dist_km * 1000 * 0.12 / 1000 * 1000) / 1000.0  # g idle + g moving -> kg
        co2_kg = (idle * 0.40 + dist_km * 120.0) / 1000.0
        return {
            "avg_wait_s": round(total_wait / sp, 2),
            "avg_travel_s": round(self.sum_travel / max(1, self.completed), 1),
            "avg_queue": round(idle / t, 1),
            "max_queue": int(self.max_queue),
            "throughput": int(self.completed),
            "throughput_hr": round(self.completed * 3600.0 / t),
            "spawned": int(self.spawned),
            "in_network": int(sum(len(d) for d in self.q) + sum(len(b) for b in self.backlog.values())),
            "stops_per_veh": round(self.stops / max(1, self.completed), 2),
            "co2_kg": round(co2_kg, 1),
            "fuel_l": round(co2_kg / 2.31, 1),
            "idle_veh_hours": round(idle / 3600.0, 2),
        }

    def replay(self):
        """Compact replay payload for the website."""
        veh = []
        for r in self.v_rec:
            t0 = r[0]
            flat = []
            for x in r[1:]:
                if x == "end":
                    flat.append(-9)
                else:
                    flat.append(int(x))
            veh.append([int(t0), flat])
        return {"vehicles": veh, "signals": self.sig_log, "series": self.series, "T": self.t}
