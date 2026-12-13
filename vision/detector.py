"""Vehicle detection with YOLOX-tiny (COCO weights).

Uses ONNX Runtime when it is installed (faster on CPU), otherwise OpenCV's DNN module.
"""
import os

import cv2
import numpy as np

VEHICLES = {2: "car", 3: "motorcycle", 5: "bus", 7: "truck"}  # COCO class ids
# Seen from straight above, a car roof looks like a phone to a COCO model (class 67).
# Only for overhead footage: it would be wrong on a street-level camera.
OVERHEAD = {**VEHICLES, 67: "car"}
SIZE = 416
STRIDES = (8, 16, 32)


def letterbox(frame):
    """Resize keeping the aspect ratio and pad to SIZE x SIZE (grey), as YOLOX expects."""
    h, w = frame.shape[:2]
    r = min(SIZE / h, SIZE / w)
    canvas = np.full((SIZE, SIZE, 3), 114, dtype=np.uint8)
    resized = cv2.resize(frame, (int(w * r), int(h * r)))
    canvas[: resized.shape[0], : resized.shape[1]] = resized
    return canvas, r


def decode(raw, ratio, conf=0.35, nms=0.45, classes=VEHICLES):
    """raw: (N, 85) network output. Returns [(x, y, w, h, score, label)] in frame pixels."""
    grids, strides = [], []
    for s in STRIDES:
        n = SIZE // s
        xv, yv = np.meshgrid(np.arange(n), np.arange(n))
        grids.append(np.stack((xv, yv), 2).reshape(-1, 2))
        strides.append(np.full((n * n, 1), s))
    grid, stride = np.concatenate(grids), np.concatenate(strides)
    xy = (raw[:, :2] + grid) * stride / ratio
    wh = np.exp(raw[:, 2:4]) * stride / ratio
    ids = list(classes)
    cls = raw[:, 5:][:, ids]
    best = cls.argmax(1)
    score = raw[:, 4] * cls[np.arange(len(raw)), best]
    keep = score >= conf
    boxes = np.concatenate([xy - wh / 2, wh], 1)[keep]
    score, best = score[keep], best[keep]
    if not len(boxes):
        return []
    chosen = np.array(cv2.dnn.NMSBoxes(boxes.tolist(), score.tolist(), conf, nms)).reshape(-1)
    return [(*map(float, boxes[i]), float(score[i]), classes[ids[best[i]]]) for i in chosen]


class Detector:
    def __init__(self, model_path, conf=0.35, overhead=False):
        try:
            import onnxruntime as ort

            options = ort.SessionOptions()
            options.intra_op_num_threads = max(1, (os.cpu_count() or 2) // 2)  # all cores is slower
            session = ort.InferenceSession(str(model_path), options, providers=["CPUExecutionProvider"])
            name = session.get_inputs()[0].name
            self.run, self.engine = (lambda blob: session.run(None, {name: blob})[0]), "onnxruntime"
        except ImportError:
            net = cv2.dnn.readNet(str(model_path))

            def run(blob):
                net.setInput(blob)
                return net.forward()

            self.run, self.engine = run, "opencv"
        self.conf = conf
        self.classes = OVERHEAD if overhead else VEHICLES

    def __call__(self, frame):
        canvas, r = letterbox(frame)
        raw = self.run(canvas.transpose(2, 0, 1)[None].astype(np.float32))
        return decode(raw[0], r, self.conf, classes=self.classes)
