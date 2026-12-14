# Hyderabad AI Traffic Arena

**Live demo:** https://hyderabad-traffic-arena.vercel.app (replays recorded simulator runs; the models do not run in the browser)

Compares three traffic-signal strategies on the real Hitech City – Gachibowli road network (OpenStreetMap):

1. **Fixed timers** (30 s / 60 s) – today's baseline
2. **Centralised AI brain** – one DQN sees every junction and sets all lights (VDN-style joint value)
3. **Smart junctions** – every junction runs its own DQN agent that also sees its neighbours (multi-agent RL, shared learning)
4. *(reference)* **Max-pressure** – a classic non-ML adaptive rule, so the AIs are compared against something honest

## Run the website
```
cd web
python -m http.server 8765
```
Open http://127.0.0.1:8765

## Ambulance green corridor (A* search)
`python sim/ambulance.py` finds a route with A* and turns the signals ahead of the ambulance green. On 12 trips and 3 traffic seeds per scenario, priority cut ambulance travel time from 311 s to 273 s on a normal day (12%) and from 317 s to 273 s in the evening rush (14%), while other vehicles waited 1.2 s and 2.7 s longer on average. A* searched 48% fewer junctions than Dijkstra over 2000 random trips. `python sim/search_figure.py` draws the comparison.

## Fuzzy logic controller
`python sim/fuzzy_benchmark.py` runs a hand-written Mamdani fuzzy controller on the benchmark's traffic. Average wait over the six scenarios: fuzzy 38.8 s, max-pressure 39.1 s, smart junctions 34.9 s, fixed 30 s 85.2 s. The rules were not tuned on these results.

Tests: `python -m pytest sim/test_features.py vision/test_vision.py`

## Camera monitor (OpenCV)
Counts vehicles from a video or webcam, tracks each one, marks which are stopped, and chooses the signal phase with an adaptive max-pressure style rule (not the trained DQN, which needs neighbouring-junction data).
```
python vision/monitor.py                          # sample video (overhead view)
python vision/monitor.py --video road.mp4 --pick  # your footage: click two zones
python vision/monitor.py --video 0 --pick         # webcam
```
Detection runs in its own thread on the newest frame, so the picture keeps the video's speed (12.5 frames per second on the sample) while boxes are refreshed about 6 to 9 times a second on an 8-thread laptop CPU and carried forward in between.

Needs `opencv-python`, optionally `onnxruntime` (faster detection), and `vision/models/yolox_tiny.onnx` from the [YOLOX releases](https://github.com/Megvii-BaseDetection/YOLOX/releases/tag/0.1.1rc0). The sample video is `car-detection.mp4` from [intel-iot-devkit/sample-videos](https://github.com/intel-iot-devkit/sample-videos) (CC BY 4.0), placed in `vision/videos/`.

Limits: tested only on that 30 s overhead clip (4 of 4 vehicles counted), not on a real junction. Overhead views need the `--overhead` flag. The signal decisions are a demonstration and control no real light.

## Rebuild everything
```
python sim/build_network.py          # OSM json -> junction graph  (data/osm_raw.json is the download)
python sim/train.py central 700      # ~50 min CPU
python sim/train.py marl 700         # ~70 min CPU
python sim/benchmark.py              # 6 scenarios x 5 controllers x 10 seeds -> web/data/*.json
python sim/extras.py                 # demand stress, sensor failure, paired statistics -> web/data/extras.json
```

## Fairness
All controllers face the same random traffic (same seed). Training used seeds 1000+; benchmark seeds are 5000-5009, never seen in training.
Scenarios: normal, morning rush, evening rush, accident, heavy rain, stadium event.

Requirements: Python 3 with numpy, torch and scipy.

Road data © OpenStreetMap contributors (ODbL).

## Honest limitations
- Demand is synthetic, not measured Hyderabad counts; results are relative, inside the simulator.
- Mesoscopic simulator (queues + saturation flow + spill-back), not car-following SUMO.
- Fixed timers split green equally between two phases (no offsets / green wave), so they are a deliberately simple baseline.
- "Smart junctions" share neural-network weights across junctions (parameter sharing) while each junction acts on its own local + neighbour observation.
- CO2 / fuel are estimates from idle and moving emission factors.
