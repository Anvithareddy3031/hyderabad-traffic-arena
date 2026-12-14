import numpy as np

from ambulance import drive, pick_trips, search
from fuzzy import urgency
from simulator import Network

NET = Network()


def test_fuzzy_keeps_green_when_nobody_waits_on_red():
    assert urgency(8, 0, 20) < 0.5


def test_fuzzy_switches_when_green_road_is_empty():
    assert urgency(0, 6, 10) > 0.5


def test_fuzzy_waits_longer_before_switching_between_two_busy_roads():
    assert urgency(12, 12, 10) < 0.5 < urgency(12, 12, 90)


def test_astar_matches_dijkstra_and_expands_fewer_junctions():
    trips = pick_trips(NET, 5, np.random.default_rng(3))
    for t in trips:
        r1, c1, closed1 = search(NET, t["from"], t["to"])
        r2, c2, closed2 = search(NET, t["from"], t["to"], use_heuristic=False)
        assert abs(c1 - c2) < 1e-6 and len(closed1) <= len(closed2)
        assert all(NET.e_to[a] == NET.e_from[b] for a, b in zip(r1, r1[1:]))  # connected route


def test_ambulance_arrives_no_later_with_priority():
    class Never:  # an agent that never switches: the worst case for an ambulance stuck at red
        def act(self, sim, eps=0.0):
            return np.zeros(sim.net.S, dtype=int)

    trip = pick_trips(NET, 1, np.random.default_rng(3))[0]
    plain, _ = drive(NET, Never(), trip["route"], 1, False, finish=False)
    green, _ = drive(NET, Never(), trip["route"], 1, True, finish=False)
    assert green is not None and (plain is None or green <= plain)
