"""Mamdani fuzzy signal controller (AI syllabus: fuzzy sets and fuzzy inference).

Inputs per junction: vehicles waiting on the green phase, vehicles waiting on the red phase, and how
long the light has been green. Output: how strongly to switch, from 0 (keep) to 1 (switch).
AND = min, rules combine with max, the answer is the centroid of the result.
"""
import numpy as np
from simulator import MIN_GREEN

U = np.linspace(0.0, 1.0, 101)  # output universe


def trap(x, a, b, c, d):
    """Trapezoid membership: 0 before a, rises to 1 at b, stays until c, back to 0 at d."""
    if b <= x <= c:
        return 1.0
    if x <= a or x >= d:
        return 0.0
    return (x - a) / (b - a) if x < b else (d - x) / (d - c)


def queue_sets(q):
    return {"none": trap(q, -1, -1, 0, 2), "some": trap(q, 0, 2, 5, 9), "long": trap(q, 5, 10, 1e9, 1e9)}


def green_sets(t):
    return {"short": trap(t, -1, -1, 12, 25), "medium": trap(t, 12, 25, 40, 55), "long": trap(t, 40, 60, 1e9, 1e9)}


KEEP = np.clip((0.5 - U) / 0.5, 0, 1)
MAYBE = np.clip(1 - np.abs(U - 0.5) / 0.25, 0, 1)
SWITCH = np.clip((U - 0.5) / 0.5, 0, 1)


def urgency(here, other, green):
    """How strongly (0..1) the junction should switch."""
    h, o, g = queue_sets(here), queue_sets(other), green_sets(green)
    waiting = max(o["some"], o["long"])  # someone is waiting on red
    rules = [
        (o["none"], KEEP),                                    # nobody waiting on red
        (min(h["none"], waiting), SWITCH),                    # green road empty, red road waiting
        (min(h["some"], o["long"]), SWITCH),
        (min(h["long"], o["some"]), KEEP),
        (min(h["some"], o["some"], g["short"]), KEEP),
        (min(h["some"], o["some"], g["medium"]), MAYBE),
        (min(h["some"], o["some"], g["long"]), SWITCH),
        (min(h["long"], o["long"], g["short"]), KEEP),
        (min(h["long"], o["long"], g["medium"]), MAYBE),
        (min(h["long"], o["long"], g["long"]), SWITCH),
        (min(g["long"], waiting), SWITCH),                    # nobody should wait forever
    ]
    out = np.zeros_like(U)
    for strength, shape in rules:
        if strength > 0:
            out = np.maximum(out, np.minimum(strength, shape))
    total = out.sum()
    return float((U * out).sum() / total) if total else 0.0


class FuzzyController:
    name = "fuzzy"
    label = "Fuzzy logic rules"

    def act(self, sim, eps=0.0):
        net = sim.net
        qs = sim.queues()
        a = np.zeros(net.S, dtype=np.int64)
        for k, nid in enumerate(net.signals):
            if sim.yellow[k] or sim.timer[k] < MIN_GREEN:
                continue
            q = [0, 0]
            for e in net.in_edges[nid]:
                q[net.e_phase[e]] += qs[e]
            ph = sim.phase[k]
            a[k] = urgency(q[ph], q[1 - ph], sim.timer[k]) > 0.5
        return a
