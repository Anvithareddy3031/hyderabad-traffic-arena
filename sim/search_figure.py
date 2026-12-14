"""Draw which junctions Dijkstra and A* expand for one ambulance trip (web/media/astar.svg)."""
import os

from ambulance import ROOT, search
from simulator import Network

W, H, PAD, TOP = 420, 400, 16, 44


def panel(net, x0, title, route, closed, colour, start, goal):
    xs, ys = [n["x"] for n in net.nodes], [n["y"] for n in net.nodes]
    k = min((W - 2 * PAD) / (max(xs) - min(xs)), (H - TOP - PAD) / (max(ys) - min(ys)))

    def pt(i):
        return x0 + PAD + (xs[i] - min(xs)) * k, TOP + (max(ys) - ys[i]) * k

    out = [f'<text x="{x0 + PAD}" y="22" font-size="15" font-weight="600" fill="#0f1b2d">{title}: {len(closed)} junctions searched</text>']
    for e in range(net.E):
        (a, b), (c, d) = pt(net.e_from[e]), pt(net.e_to[e])
        out.append(f'<line x1="{a:.0f}" y1="{b:.0f}" x2="{c:.0f}" y2="{d:.0f}" stroke="#c9d2df" stroke-width="1.2"/>')
    for e in route:
        (a, b), (c, d) = pt(net.e_from[e]), pt(net.e_to[e])
        out.append(f'<line x1="{a:.0f}" y1="{b:.0f}" x2="{c:.0f}" y2="{d:.0f}" stroke="#d93025" stroke-width="4" stroke-linecap="round"/>')
    for n in closed:
        a, b = pt(n)
        out.append(f'<circle cx="{a:.0f}" cy="{b:.0f}" r="4" fill="{colour}"/>')
    for n, label in ((start, "Start"), (goal, "Hospital end")):
        a, b = pt(n)
        anchor = "end" if a > x0 + W / 2 else "start"
        out.append(f'<circle cx="{a:.0f}" cy="{b:.0f}" r="7" fill="#fff" stroke="#0f1b2d" stroke-width="2.5"/>')
        out.append(f'<text x="{a + (-11 if anchor == "end" else 11):.0f}" y="{b - 8:.0f}" text-anchor="{anchor}" font-size="13" fill="#0f1b2d">{label.split()[0] if label == "Start" else "Destination"}</text>')
    return out


def main():
    net = Network()
    lm = net.raw["landmarks"]
    start, goal = lm["Gachibowli"], lm["Madhapur"]
    r1, _, c1 = search(net, start, goal, use_heuristic=False)
    r2, _, c2 = search(net, start, goal)
    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {2 * W} {H}" font-family="system-ui,Segoe UI,sans-serif">',
           f'<rect width="{2 * W}" height="{H}" fill="#fff"/>']
    svg += panel(net, 0, "Dijkstra", r1, c1, "#8a94a6", start, goal)
    svg += panel(net, W, "A*", r2, c2, "#1a56db", start, goal)
    path = os.path.join(ROOT, "web", "media", "astar.svg")
    open(path, "w", encoding="utf-8").write("\n".join(svg + ["</svg>"]))
    print(path, "dijkstra", len(c1), "astar", len(c2), "same route", r1 == r2)


if __name__ == "__main__":
    main()
