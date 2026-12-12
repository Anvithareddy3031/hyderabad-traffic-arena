"""Build a signalised junction graph for the Hitech City - Gachibowli corridor from raw OSM data."""
import json, math, collections, heapq, sys, os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
raw = json.load(open(os.path.join(ROOT, "data", "osm_raw.json"), encoding="utf-8"))["elements"]
ways = [e for e in raw if e["type"] == "way"]

LAT0, LON0 = 17.440, 78.372
KX = 111320 * math.cos(math.radians(LAT0))
KY = 110540


def proj(lat, lon):
    return ((lon - LON0) * KX, (lat - LAT0) * KY)


CLASS = {  # lanes per direction, free-flow speed m/s, importance
    "trunk": (3, 16.0, 4), "primary": (3, 14.0, 3), "secondary": (2, 12.0, 2), "tertiary": (1, 10.0, 1)}

# keep at-grade roads only (flyovers / underpasses do not form junctions)
use = []
for w in ways:
    t = w["tags"]
    if t.get("bridge") in ("yes", "viaduct") or t.get("tunnel") in ("yes", "building_passage") or t.get("layer", "0") not in ("0",):
        continue
    if not w.get("geometry"):
        continue
    use.append(w)

# node usage counting by rounded coordinate
def key(p):
    return (round(p["lat"], 6), round(p["lon"], 6))

use_count = collections.Counter()
for w in use:
    for p in w["geometry"]:
        use_count[key(p)] += 1
ends = collections.Counter()
for w in use:
    ends[key(w["geometry"][0])] += 1
    ends[key(w["geometry"][-1])] += 1

cand = {k for k, c in use_count.items() if c >= 2 or ends[k]}
# cluster candidate nodes within 45 m (merges divided-carriageway crossings)
cl_pts = list(cand)
xy = {k: proj(*k) for k in cl_pts}
parent = {k: k for k in cl_pts}

def find(a):
    while parent[a] != a:
        parent[a] = parent[parent[a]]
        a = parent[a]
    return a

R = 45.0
grid = collections.defaultdict(list)
for k in cl_pts:
    grid[(int(xy[k][0] // R), int(xy[k][1] // R))].append(k)
for k in cl_pts:
    gx, gy = int(xy[k][0] // R), int(xy[k][1] // R)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for m in grid.get((gx + dx, gy + dy), []):
                if m != k and math.dist(xy[k], xy[m]) < R:
                    parent[find(k)] = find(m)
clusters = collections.defaultdict(list)
for k in cl_pts:
    clusters[find(k)].append(k)
cid = {}
cent = {}
for i, (r, ms) in enumerate(clusters.items()):
    cx = sum(xy[m][0] for m in ms) / len(ms)
    cy = sum(xy[m][1] for m in ms) / len(ms)
    cent[i] = (cx, cy)
    for m in ms:
        cid[m] = i

# edges between consecutive clusters along each way
edges = {}  # (a,b) -> dict
for w in use:
    c = CLASS.get(w["tags"]["highway"], CLASS["tertiary"])
    seq = []  # (cluster, geometry index)
    for i, p in enumerate(w["geometry"]):
        k = key(p)
        if k in cid:
            if not seq or seq[-1][0] != cid[k]:
                seq.append((cid[k], i))
    for (a, ia), (b, ib) in zip(seq, seq[1:]):
        if a == b:
            continue
        pts = [proj(p["lat"], p["lon"]) for p in w["geometry"][ia:ib + 1]]
        length = sum(math.dist(pts[j], pts[j + 1]) for j in range(len(pts) - 1))
        if length < 20:
            continue
        for u, v, pp in ((a, b, pts), (b, a, pts[::-1])):
            cur = edges.get((u, v))
            if cur is None or c[2] > cur["imp"] or (c[2] == cur["imp"] and length < cur["len"]):
                edges[(u, v)] = {"len": length, "pts": pp, "lanes": c[0], "speed": c[1], "imp": c[2],
                                  "name": w["tags"].get("name", "")}

# largest connected component
adj = collections.defaultdict(set)
for (u, v) in edges:
    adj[u].add(v)
    adj[v].add(u)
seen, best = set(), []
for s in adj:
    if s in seen:
        continue
    comp, st = [], [s]
    seen.add(s)
    while st:
        x = st.pop()
        comp.append(x)
        for y in adj[x]:
            if y not in seen:
                seen.add(y)
                st.append(y)
    if len(comp) > len(best):
        best = comp
keep = set(best)

# iteratively prune dead-end stubs that are not near the map boundary (keeps real entry/exit gates only)
xs = [cent[i][0] for i in keep]
ys = [cent[i][1] for i in keep]
minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
def near_edge(i, m=450):
    x, y = cent[i]
    return x < minx + m or x > maxx - m or y < miny + m or y > maxy - m
changed = True
while changed:
    changed = False
    for i in list(keep):
        nb = [j for j in adj[i] if j in keep]
        if len(nb) <= 1 and not near_edge(i):
            keep.discard(i)
            changed = True
    # also remove pass-through degree-2 nodes by contraction is skipped; they act as signalised mid-block (merged below)

# degree-2 contraction: merge chains so that every kept node is a junction (deg>=3) or a gate (deg 1)
def nbrs(i):
    return [j for j in adj[i] if j in keep]
changed = True
while changed:
    changed = False
    for i in list(keep):
        nb = nbrs(i)
        if len(nb) == 2:
            a, b = nb
            if a == b or (a, b) in edges and False:
                continue
            e1, e2 = edges.get((a, i)), edges.get((i, b))
            f1, f2 = edges.get((b, i)), edges.get((i, a))
            if not (e1 and e2 and f1 and f2):
                continue
            def merge(x, y):
                return {"len": x["len"] + y["len"], "pts": x["pts"] + y["pts"][1:], "lanes": min(x["lanes"], y["lanes"]),
                        "speed": min(x["speed"], y["speed"]), "imp": max(x["imp"], y["imp"]), "name": x["name"] or y["name"]}
            if (a, b) in edges and (b, a) in edges:
                # alternate route exists already; just drop the node
                pass
            else:
                edges[(a, b)] = merge(e1, e2)
                edges[(b, a)] = merge(f1, f2)
            for k in ((a, i), (i, a), (b, i), (i, b)):
                edges.pop(k, None)
            adj[a].discard(i); adj[b].discard(i)
            adj[a].add(b); adj[b].add(a)
            keep.discard(i)
            changed = True

# final indexing
order = sorted(keep, key=lambda i: (cent[i][1], cent[i][0]))
idx = {c: n for n, c in enumerate(order)}
nodes = []
for c in order:
    x, y = cent[c]
    lat = LAT0 + y / KY
    lon = LON0 + x / KX
    deg = len([j for j in adj[c] if j in keep])
    nodes.append({"id": idx[c], "lat": round(lat, 6), "lon": round(lon, 6), "x": round(x, 1), "y": round(y, 1), "deg": deg,
                  "kind": "junction" if deg >= 3 else "gate"})

E = []
for (u, v), e in edges.items():
    if u in keep and v in keep:
        geo = [[round(LAT0 + p[1] / KY, 6), round(LON0 + p[0] / KX, 6)] for p in e["pts"]]
        E.append({"id": len(E), "from": idx[u], "to": idx[v], "len": round(e["len"], 1), "lanes": e["lanes"],
                  "speed": e["speed"], "imp": e["imp"], "name": e["name"], "geo": geo})

# signal phases: group incoming edges of each junction into two axes by bearing
def bearing(p, q):
    return math.degrees(math.atan2(q[0] - p[0], q[1] - p[1])) % 360
for n in nodes:
    inc = [e for e in E if e["to"] == n["id"]]
    for e in inc:
        pts = e["geo"]
        # bearing of approach (last segment direction, travelling towards junction)
        a, b = pts[-2], pts[-1]
        e["bearing"] = round(bearing(proj(*a), proj(*b)), 1)
    if n["kind"] == "junction" and inc:
        # choose axis split: main axis = bearing of most important incoming road
        ref = max(inc, key=lambda e: e["imp"] * 1000 + e["len"])["bearing"]
        for e in inc:
            d = abs(((e["bearing"] - ref + 180) % 360) - 180)  # 0..180
            e["phase"] = 0 if (d < 45 or d > 135) else 1
        if all(e["phase"] == inc[0]["phase"] for e in inc):  # degenerate: split by order
            inc.sort(key=lambda e: e["bearing"])
            for k, e in enumerate(inc):
                e["phase"] = k % 2
    else:
        for e in inc:
            e["phase"] = 0

out = {"origin": [LAT0, LON0], "nodes": nodes, "edges": E}
# names of landmarks: nearest node
LM = {"Cyber Towers": (17.4504, 78.3809), "Mindspace": (17.4375, 78.3800), "HITEC City": (17.4435, 78.3772),
      "Inorbit Mall": (17.4338, 78.3869), "Gachibowli": (17.4401, 78.3489), "ISB": (17.4344, 78.3424),
      "Kondapur": (17.4600, 78.3650), "Madhapur": (17.4486, 78.3908), "Raidurg": (17.4250, 78.3790)}
lm = {}
for name, (la, lo) in LM.items():
    x, y = proj(la, lo)
    n = min(nodes, key=lambda n: (n["x"] - x) ** 2 + (n["y"] - y) ** 2)
    lm[name] = n["id"]
out["landmarks"] = lm
json.dump(out, open(os.path.join(ROOT, "data", "network.json"), "w"))
print("nodes", len(nodes), "junctions", sum(n["kind"] == "junction" for n in nodes), "gates", sum(n["kind"] == "gate" for n in nodes), "edges", len(E))
print("bbox m", minx, maxx, miny, maxy)
print("landmarks", lm)
