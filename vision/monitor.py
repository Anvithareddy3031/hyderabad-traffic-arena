"""Count and monitor vehicles from a video or webcam, and suggest signal timing.

  python monitor.py                              sample video, on screen
  python monitor.py --video road.mp4 --pick      click your own two zones first
  python monitor.py --video 0                    webcam
Press q to quit.
"""
import argparse
import csv
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np

from detector import Detector
from logic import Signal, Tracker, zone_of

HERE = Path(__file__).parent
DEFAULT_ZONES = [[[0, 0], [0.5, 0], [0.5, 1], [0, 1]], [[0.5, 0], [1, 0], [1, 1], [0.5, 1]]]
COLOURS = [(255, 170, 40), (60, 200, 255)]  # zone A, zone B (BGR)


def pick_zones(frame):
    """Click 4 corners for zone A, then 4 for zone B."""
    h, w = frame.shape[:2]
    points = []
    cv2.namedWindow("pick zones")
    cv2.setMouseCallback("pick zones", lambda e, x, y, *_: points.append([x / w, y / h]) if e == cv2.EVENT_LBUTTONDOWN and len(points) < 8 else None)
    while len(points) < 8:
        view = frame.copy()
        for i, (x, y) in enumerate(points):
            cv2.circle(view, (int(x * w), int(y * h)), 5, COLOURS[i // 4], -1)
        cv2.putText(view, f"Click corner {len(points) % 4 + 1} of zone {'AB'[len(points) // 4]}", (10, 25), 0, 0.7, (255, 255, 255), 2)
        cv2.imshow("pick zones", view)
        if cv2.waitKey(30) & 0xFF == ord("q"):
            raise SystemExit("cancelled")
    cv2.destroyWindow("pick zones")
    return [points[:4], points[4:]]


def draw(frame, tracker, seen, zones, present, queued, total, signal, t):
    h, w = frame.shape[:2]
    for i, poly in enumerate(zones):
        pts = (np.array(poly) * [w, h]).astype(int)
        cv2.polylines(frame, [pts], True, COLOURS[i], 2)
    for tid in seen:
        x, y, bw, bh = map(int, tracker.box_at(tid, t))
        still = tracker.stopped(tid)
        colour = (40, 40, 230) if still else (80, 220, 80)
        cv2.rectangle(frame, (x, y), (x + bw, y + bh), colour, 2)
        cv2.putText(frame, f"#{tid} {tracker.tracks[tid]['label']}", (x, max(14, y - 5)), 0, 0.5, colour, 2)
    panel = np.zeros((86, w, 3), np.uint8)
    for i, state in enumerate(signal.state_for_zones()):
        lamp = {"GREEN": (70, 200, 70), "YELLOW": (30, 200, 240), "RED": (50, 50, 220)}[state]
        x = 12 + i * (w // 3)
        cv2.circle(panel, (x + 12, 30), 12, lamp, -1)
        cv2.putText(panel, f"Zone {'AB'[i]}: {state}", (x + 34, 36), 0, 0.6, COLOURS[i], 2)
        cv2.putText(panel, f"vehicles {present[i]}   stopped {queued[i]}", (x, 68), 0, 0.55, (230, 230, 230), 1)
    cv2.putText(panel, f"Total seen: {total}", (12 + 2 * (w // 3), 36), 0, 0.6, (255, 255, 255), 2)
    return np.vstack([frame, panel])


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--video", default=str(HERE / "videos" / "car-detection.mp4"), help="video file, or 0 for webcam")
    ap.add_argument("--model", default=str(HERE / "models" / "yolox_tiny.onnx"))
    ap.add_argument("--zones", default=str(HERE / "zones.json"))
    ap.add_argument("--pick", action="store_true", help="click the two zones and save them")
    ap.add_argument("--conf", type=float, default=0.35)
    ap.add_argument("--overhead", action="store_true", help="camera looks straight down (on for the sample video)")
    ap.add_argument("--headless", action="store_true", help="no window")
    ap.add_argument("--out", default=str(HERE / "output"))
    args = ap.parse_args()

    live = args.video.isdigit()
    cap = cv2.VideoCapture(int(args.video) if live else args.video)
    ok, frame = cap.read()
    if not ok:
        raise SystemExit(f"cannot read video: {args.video}")
    if args.pick:
        zones = pick_zones(frame)
        Path(args.zones).write_text(json.dumps(zones))
    elif Path(args.zones).exists():
        zones = json.loads(Path(args.zones).read_text())
    else:
        zones = DEFAULT_ZONES

    sample = Path(args.video).name == "car-detection.mp4"
    detector = Detector(args.model, args.conf, overhead=args.overhead or sample)
    tracker = Tracker()
    signal = Signal()
    out = Path(args.out)
    out.mkdir(exist_ok=True)
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    writer, counted, rows = None, set(), []
    h, w = frame.shape[:2]
    detector(frame)  # warm up, so the first real frame is not slow
    # The detector runs in its own thread and always takes the newest frame, so the picture never waits
    # for it. A video file is played at its own speed, like a camera would deliver it.
    pool = ThreadPoolExecutor(max_workers=1)
    job, job_t, seen, detections, behind = None, 0.0, [], 0, 0.0
    started, t, index = time.time(), 0.0, 0

    while ok:
        if not live:
            wait = started + index / fps - time.time()
            if wait > 0:
                time.sleep(wait)
            behind = max(behind, -wait)
        now = time.time() - started if live else index / fps
        dt, t = now - t, now
        if job is not None and job.done():
            seen = tracker.update(job.result(), job_t)
            job, detections = None, detections + 1
            counted.update(tid for tid in seen if tracker.tracks[tid]["hits"] >= 3)  # skip one-off false hits
        if job is None:
            job, job_t = pool.submit(detector, frame.copy()), t
        present, queued = [0, 0], [0, 0]
        for tid in seen:
            x, y, bw, bh = tracker.box_at(tid, t)
            z = zone_of(((x + bw / 2) / w, (y + bh / 2) / h), zones)
            if z is not None:
                present[z] += 1
                queued[z] += tracker.stopped(tid)
        signal.step(queued, dt)
        view = draw(frame, tracker, seen, zones, present, queued, len(counted), signal, t)
        if writer is None:
            writer = cv2.VideoWriter(str(out / "annotated.mp4"), cv2.VideoWriter_fourcc(*"mp4v"), fps, (view.shape[1], view.shape[0]))
        writer.write(view)
        if not rows or t - rows[-1][0] >= 1:
            rows.append([round(t, 1), *present, *queued, len(counted), signal.phase])
        if not args.headless:
            cv2.imshow("traffic monitor (q to quit)", view)
            if cv2.waitKey(1) & 0xFF == ord("q"):
                break
        ok, frame = cap.read()
        index += 1

    elapsed = time.time() - started
    pool.shutdown()
    cap.release()
    writer.release()
    cv2.destroyAllWindows()
    with open(out / "counts.csv", "w", newline="") as f:
        c = csv.writer(f)
        c.writerow(["second", "vehicles_A", "vehicles_B", "stopped_A", "stopped_B", "total_seen", "green_phase"])
        c.writerows(rows)
    print(f"frames {index} in {elapsed:.1f}s ({index / elapsed:.1f} shown per second), vehicles counted {len(counted)}")
    print(f"detector: {detector.engine}, {detections / elapsed:.1f} detections per second")
    if not live:
        print(f"furthest the picture fell behind the video: {behind:.2f}s")
    print(f"saved {out / 'annotated.mp4'} and {out / 'counts.csv'}")


if __name__ == "__main__":
    main()
