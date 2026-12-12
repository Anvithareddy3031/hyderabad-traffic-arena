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
