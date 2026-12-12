"""Three signal-control strategies (+ a classic non-ML baseline) for the Hyderabad corridor."""
import numpy as np
import torch
import torch.nn as nn
from simulator import OBS_DIM, NB_DIM, MIN_GREEN


# --------------------------------------------------------------------------- 1. fixed timers
class FixedTimer:
    name = "fixed"

    def __init__(self, green):
        self.green = green
        self.label = f"Fixed {green}s timer"

    def act(self, sim, eps=0.0):
        a = np.zeros(sim.net.S, dtype=np.int64)
        for s in range(sim.net.S):
            if sim.yellow[s] == 0 and sim.timer[s] >= self.green:
                a[s] = 1
        return a


# --------------------------------------------------------------------------- classic max-pressure (reference, not ML)
class MaxPressure:
    name = "maxpressure"
    label = "Actuated max-pressure (non-ML)"

    def act(self, sim, eps=0.0):
        net = sim.net
        qs = sim.queues()
        a = np.zeros(net.S, dtype=np.int64)
        for k, nid in enumerate(net.signals):
            pr = [0.0, 0.0]
            for e in net.in_edges[nid]:
                down = sum(len(sim.q[o]) / net.e_cap[o] for o in net.out_edges[nid]) / max(1, len(net.out_edges[nid]))
                pr[net.e_phase[e]] += qs[e] * (1.0 - 0.5 * down)
            cur = sim.phase[k]
            if sim.yellow[k] == 0 and sim.timer[k] >= MIN_GREEN and (pr[1 - cur] > pr[cur] * 1.25 + 1 or sim.timer[k] >= 70):
                a[k] = 1
        return a


# --------------------------------------------------------------------------- shared helpers
def mlp(i, h, o):
    return nn.Sequential(nn.Linear(i, h), nn.ReLU(), nn.Linear(h, h), nn.ReLU(), nn.Linear(h, o))


def can_switch(sim):
    return np.array([sim.yellow[s] == 0 and sim.timer[s] >= MIN_GREEN for s in range(sim.net.S)])


# --------------------------------------------------------------------------- 2. centralised brain
class CentralBrain:
    """One network sees the whole city and outputs a keep/switch value for EVERY junction.
    Joint value = sum of per-junction values (VDN-style), trained on the shared city-wide reward."""
    name = "central"
    label = "Centralised AI brain"

    def __init__(self, S, hidden=256):
        self.S = S
        self.net = mlp(S * OBS_DIM, hidden, S * 2)

    def obs(self, sim, qs=None):
        return sim.local_obs(qs).reshape(-1)

    def q_values(self, x):
        return self.net(x).view(-1, self.S, 2)

    def act(self, sim, eps=0.0, rng=None):
        x = torch.from_numpy(self.obs(sim)).unsqueeze(0)
        with torch.no_grad():
            q = self.q_values(x)[0]
        a = q.argmax(dim=1).numpy()
        if eps > 0:
            r = rng.random(self.S) < eps
            a = np.where(r, rng.integers(0, 2, self.S), a)
        return a * can_switch(sim)


# --------------------------------------------------------------------------- 3. decentralised neighbour-aware agents
class LocalAgents:
    """Every junction runs its own agent (same architecture, shared learning so all of them improve together).
    Each agent sees only its own queues plus a summary of its adjacent junctions' queues/phases."""
    name = "marl"
    label = "Local AI per junction (talk to neighbours)"

    def __init__(self, hidden=64):
        self.net = mlp(OBS_DIM + NB_DIM, hidden, 2)

    def obs(self, sim, qs=None):
        loc = sim.local_obs(qs)
        return np.concatenate([loc, sim.neigh_obs(loc)], axis=1)

    def act(self, sim, eps=0.0, rng=None):
        x = torch.from_numpy(self.obs(sim))
        with torch.no_grad():
            q = self.net(x)
        a = q.argmax(dim=1).numpy()
        if eps > 0:
            r = rng.random(sim.net.S) < eps
            a = np.where(r, rng.integers(0, 2, sim.net.S), a)
        return a * can_switch(sim)


def load_agent(kind, S, path):
    if kind == "central":
        ag = CentralBrain(S)
    else:
        ag = LocalAgents()
    ag.net.load_state_dict(torch.load(path, map_location="cpu"))
    ag.net.eval()
    return ag
