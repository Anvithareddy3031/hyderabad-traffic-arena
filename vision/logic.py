"""Tracking, zone counting and the signal decision made from camera counts."""
import os
import sys
from collections import deque

import cv2
import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "sim"))
from simulator import DEC_DT, LOST, MIN_GREEN  # noqa: E402


class Tracker:
    """Matches each detection to the nearest earlier one, so a vehicle is counted once."""

    def __init__(self, max_missed=1.0, still_window=1.0):
        self.tracks, self.next_id = {}, 1
        self.max_missed, self.still_window = max_missed, still_window

    def update(self, detections, t):
        free = dict(self.tracks)
        seen = []
        for x, y, w, h, score, label in sorted(detections, key=lambda d: -d[4]):
            c = (x + w / 2, y + h / 2)
            best, dist = None, max(w, h) * 0.8
            for tid, tr in free.items():
                d = np.hypot(c[0] - tr["pos"][-1][1], c[1] - tr["pos"][-1][2])
                if d < dist:
                    best, dist = tid, d
            if best is None:
                best, self.next_id = self.next_id, self.next_id + 1
                self.tracks[best] = {"pos": deque(maxlen=200), "hits": 0}
            free.pop(best, None)
            tr = self.tracks[best]
            tr["pos"].append((t, c[0], c[1]))
            tr.update(box=(x, y, w, h), label=label, last=t, hits=tr["hits"] + 1)
            seen.append(best)
        self.tracks = {k: v for k, v in self.tracks.items() if t - v["last"] <= self.max_missed}
        return seen

    def box_at(self, tid, t, limit=0.4):
        """Where the box should be at time t, from its recent speed (fills the gap between detections)."""
        tr = self.tracks[tid]
        x, y, w, h = tr["box"]
        t1, x1, y1 = tr["pos"][-1]
        earlier = [p for p in tr["pos"] if t1 - p[0] >= 0.15]
        if not earlier:
            return x, y, w, h
        t0, x0, y0 = earlier[-1]
        ahead = min(max(t - t1, 0.0), limit) / (t1 - t0)
        return x + (x1 - x0) * ahead, y + (y1 - y0) * ahead, w, h

    def stopped(self, tid):
        """True when the vehicle has barely moved for the last `still_window` seconds."""
        tr = self.tracks[tid]
        t, x, y = tr["pos"][-1]
        old = [p for p in tr["pos"] if t - p[0] >= self.still_window]
        if not old:
            return False
        _, ox, oy = old[-1]
        return bool(np.hypot(x - ox, y - oy) < 0.15 * np.hypot(*tr["box"][2:]))


def zone_of(box, zones):
    """Index of the zone containing the box centre, or None. Zones are polygons in 0..1 frame units."""
    x, y = box
    for i, poly in enumerate(zones):
        if cv2.pointPolygonTest(np.array(poly, np.float32), (float(x), float(y)), False) >= 0:
            return i
    return None


def adaptive_rule(queue, phase, timer):
    """Max-pressure style: switch when the red side has clearly more stopped vehicles, or has waited 70 s."""
    here, other = queue[phase], queue[1 - phase]
    return int(other > here * 1.25 + 1 or (timer >= 70 and other > 0))


class Signal:
    """Two-phase signal (zone A = phase 0, zone B = phase 1) driven by the stopped-vehicle counts.

    The simulator's trained DQN is not used here: it expects data from neighbouring junctions, and
    with a single camera it never asked to switch.
    """

    def __init__(self, decide=adaptive_rule):
        self.decide = decide
        self.phase, self.timer, self.yellow, self.clock = 0, 0.0, 0.0, 0.0

    def step(self, queue, dt):
        self.timer += dt
        if self.yellow > 0:
            self.yellow -= dt
            if self.yellow <= 0:
                self.phase, self.timer, self.yellow = 1 - self.phase, 0.0, 0.0
        self.clock += dt
        if self.clock >= DEC_DT:
            self.clock = 0.0
            if self.yellow <= 0 and self.timer >= MIN_GREEN and self.decide(queue, self.phase, self.timer):
                self.yellow = float(LOST)

    def state_for_zones(self):
        """Light shown to zone A and zone B."""
        lights = ["RED", "RED"]
        lights[self.phase] = "YELLOW" if self.yellow > 0 else "GREEN"
        return lights
