"""Train the centralised brain or the decentralised local agents with DQN.   usage: python train.py central|marl [episodes]"""
import sys, os, json, time, random, copy
import numpy as np
import torch
import torch.nn as nn
from simulator import Network, Sim, DEC_DT, SCENARIOS
from controllers import CentralBrain, LocalAgents, can_switch, FixedTimer

torch.set_num_threads(2)
kind = sys.argv[1]
EPISODES = int(sys.argv[2]) if len(sys.argv) > 2 else 500
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
net = Network()
S = net.S
rng = np.random.default_rng(1 if kind == "central" else 2)
random.seed(5)
torch.manual_seed(7)

agent = CentralBrain(S) if kind == "central" else LocalAgents()
target = copy.deepcopy(agent.net)
opt = torch.optim.Adam(agent.net.parameters(), lr=1e-3 if kind == "marl" else 2e-4)
GAMMA = 0.95 if kind == 'marl' else 0.9
BUF = 60000 if kind == "central" else 250000
buf_s = buf_a = buf_r = buf_n = buf_d = None
ptr, size = 0, 0
BATCH = 128 if kind == "central" else 512


def push(s, a, r, ns, d):
    global buf_s, buf_a, buf_r, buf_n, buf_d, ptr, size
    n = len(s)
    if buf_s is None:
        buf_s = np.zeros((BUF,) + s.shape[1:], np.float32)
        buf_n = np.zeros_like(buf_s)
        buf_a = np.zeros((BUF,) + a.shape[1:], np.int64)
        buf_r = np.zeros((BUF,) + r.shape[1:], np.float32)
        buf_d = np.zeros(BUF, np.float32)
    for i in range(n):
        buf_s[ptr], buf_a[ptr], buf_r[ptr], buf_n[ptr], buf_d[ptr] = s[i], a[i], r[i], ns[i], d
        ptr = (ptr + 1) % BUF
        size = min(size + 1, BUF)


def learn():
    if size < 1000:
        return 0.0
    idx = np.random.randint(0, size, BATCH)
    s = torch.from_numpy(buf_s[idx]); ns = torch.from_numpy(buf_n[idx])
    a = torch.from_numpy(buf_a[idx]); r = torch.from_numpy(buf_r[idx]); d = torch.from_numpy(buf_d[idx])
    if kind == "central":
        q = agent.q_values(s).gather(2, a.unsqueeze(2)).squeeze(2).mean(1)
        with torch.no_grad():
            na = agent.q_values(ns).argmax(2, keepdim=True)
            nq = target_q(ns).gather(2, na).squeeze(2).mean(1)
            y = r + GAMMA * (1 - d) * nq
    else:
        q = agent.net(s).gather(1, a.unsqueeze(1)).squeeze(1)
        with torch.no_grad():
            na = agent.net(ns).argmax(1, keepdim=True)
            nq = target(ns).gather(1, na).squeeze(1)
            y = r + GAMMA * (1 - d) * nq
    loss = nn.functional.smooth_l1_loss(q, y)
    opt.zero_grad(); loss.backward()
    nn.utils.clip_grad_norm_(agent.net.parameters(), 5.0)
    opt.step()
    return float(loss)


def target_q(x):
    return target(x).view(-1, S, 2)


def evaluate(seeds=((("normal", 900)), ("morning", 901), ("evening", 902), ("accident", 903))):
    agent.net.eval()
    waits = []
    for sc, sd in seeds:
        sim = Sim(net, sc, sd, 1200)
        while sim.t < sim.T:
            a = agent.act(sim, 0.0, rng)
            for s in range(S):
                if a[s]:
                    sim.switch(s)
            sim.run(DEC_DT)
        waits.append(sim.metrics()["avg_wait_s"])
    agent.net.train()
    return float(np.mean(waits))


def baseline():
    fx = FixedTimer(30)
    out = []
    for sc, sd in (("normal", 900), ("morning", 901), ("evening", 902), ("accident", 903)):
        sim = Sim(net, sc, sd, 1200)
        while sim.t < sim.T:
            a = fx.act(sim)
            for s in range(S):
                if a[s]:
                    sim.switch(s)
            sim.run(DEC_DT)
        out.append(sim.metrics()["avg_wait_s"])
    return float(np.mean(out))


log = {"kind": kind, "baseline_fixed30": baseline(), "eval": [], "train": []}
print("baseline fixed30 eval wait", log["baseline_fixed30"], flush=True)
best, step_count = 1e9, 0
scs = list(SCENARIOS.keys())
t_start = time.time()
agent.net.train()
for ep in range(EPISODES):
    eps = max(0.05, 1.0 - ep / (EPISODES * 0.55))
    sc = scs[ep % len(scs)]
    sim = Sim(net, sc, 1000 + ep, 1200, rate=1.8 * float(rng.uniform(0.75, 1.25)))
    qs = sim.queues()
    x = agent.obs(sim, qs)
    prev_pressure = sim.pressure(qs)
    ep_loss, ep_steps = 0.0, 0
    while sim.t < sim.T:
        a = agent.act(sim, eps, rng)
        for s in range(S):
            if a[s]:
                sim.switch(s)
        sim.run(DEC_DT)
        qs = sim.queues()
        nx = agent.obs(sim, qs)
        pr = sim.pressure(qs)
        done = float(sim.t >= sim.T)
        if kind == "central":
            r = np.float32(-pr.sum() / (S * 8.0))
            push(x[None], a[None], np.array([r])[None].reshape(1), nx[None], done)
        else:
            nb = np.array([pr[net.neigh[k]].mean() if net.neigh[k] else pr[k] for k in range(S)], np.float32)
            r = -(pr + 0.5 * nb) / 15.0
            push(x, a, r, nx, done)
        x = nx
        for _ in range(2):
            ep_loss += learn()
        ep_steps += 1
        step_count += 1
        if kind == "marl":
            if step_count % 400 == 0:
                target.load_state_dict(agent.net.state_dict())
        else:
            with torch.no_grad():
                for tp, p_ in zip(target.parameters(), agent.net.parameters()):
                    tp.mul_(0.99).add_(0.01 * p_)
    m = sim.metrics()
    log["train"].append({"ep": ep, "scenario": sc, "wait": m["avg_wait_s"], "eps": round(eps, 3)})
    if ep % 10 == 0 or ep == EPISODES - 1:
        ev = evaluate()
        log["eval"].append({"ep": ep, "wait": round(ev, 2)})
        if ev < best:
            best = ev
            torch.save(agent.net.state_dict(), os.path.join(ROOT, "models", f"{kind}.pt"))
        print(f"ep {ep} sc={sc} train_wait={m['avg_wait_s']} eval={ev:.1f} best={best:.1f} eps={eps:.2f} t={time.time()-t_start:.0f}s", flush=True)
        json.dump(log, open(os.path.join(ROOT, "models", f"{kind}_training.json"), "w"))
print("done best", best)
