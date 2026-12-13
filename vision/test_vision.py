import numpy as np

from detector import SIZE, decode, letterbox
from logic import Signal, Tracker, zone_of


def test_letterbox_keeps_aspect_ratio():
    canvas, r = letterbox(np.zeros((432, 768, 3), np.uint8))
    assert canvas.shape == (SIZE, SIZE, 3) and abs(r - SIZE / 768) < 1e-9


def test_decode_places_a_car_box():
    raw = np.zeros((3549, 85), np.float32)
    raw[52 * 2 + 3, :5] = [0.5, 0.5, np.log(4), np.log(2), 0.9]  # cell (3, 2) of stride 8
    raw[52 * 2 + 3, 5 + 2] = 0.9
    (x, y, w, h, score, label), = decode(raw, ratio=1.0)
    assert label == "car" and np.allclose([x + w / 2, y + h / 2, w, h], [28, 20, 32, 16])


def test_tracker_keeps_one_id_and_detects_stopping():
    tr = Tracker()
    for i in range(20):
        ids = tr.update([(100.0, 100.0, 40.0, 30.0, 0.9, "car")], i * 0.1)
    assert ids == [1] and tr.stopped(1)
    moving = Tracker()
    for i in range(20):
        ids = moving.update([(100.0 + 10 * i, 100.0, 40.0, 30.0, 0.9, "car")], i * 0.1)
    assert ids == [1] and not moving.stopped(1)


def test_zone_of():
    zones = [[[0, 0], [0.5, 0], [0.5, 1], [0, 1]], [[0.5, 0], [1, 0], [1, 1], [0.5, 1]]]
    assert zone_of((0.2, 0.5), zones) == 0 and zone_of((0.8, 0.5), zones) == 1


def test_signal_respects_minimum_green_and_yellow():
    s = Signal()
    for _ in range(7):
        s.step([0, 5], 1.0)
    assert s.state_for_zones() == ["GREEN", "RED"]
    for _ in range(3):
        s.step([0, 5], 1.0)
    assert s.state_for_zones() == ["YELLOW", "RED"]
    for _ in range(3):
        s.step([0, 5], 1.0)
    assert s.state_for_zones() == ["RED", "GREEN"]


def test_signal_stays_when_the_red_side_is_empty():
    s = Signal()
    for _ in range(200):
        s.step([0, 0], 1.0)
    assert s.state_for_zones() == ["GREEN", "RED"]


def test_box_is_carried_forward_between_detections():
    tr = Tracker()
    for i in range(5):
        tr.update([(100.0 + 20 * i, 50.0, 40.0, 30.0, 0.9, "car")], i * 0.2)  # 100 px per second
    assert np.isclose(tr.box_at(1, 0.9)[0], 190.0)
    assert np.isclose(tr.box_at(1, 9.0)[0], 220.0)  # never guesses more than 0.4 s ahead
