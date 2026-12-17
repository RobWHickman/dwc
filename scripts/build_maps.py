"""Fetch OpenStreetMap data for each area and write compact drawings to public/maps/."""
import json, math, pathlib, sys, time, urllib.parse, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]
ASPECT = 390 / 500          # width / height of the map frame
M = 111320                  # metres per degree of latitude


def bbox(pts):
    """(south, west, north, east) around the pins, padded and matched to the frame shape."""
    lat0 = (min(p[0] for p in pts) + max(p[0] for p in pts)) / 2
    lon0 = (min(p[1] for p in pts) + max(p[1] for p in pts)) / 2
    k = math.cos(math.radians(lat0))
    w = (max(p[1] for p in pts) - min(p[1] for p in pts)) * M * k
    h = (max(p[0] for p in pts) - min(p[0] for p in pts)) * M
    h = max(h * 1.3, w * 1.3 / ASPECT, 700)
    w = h * ASPECT
    return (lat0 - h / 2 / M, lon0 - w / 2 / M / k, lat0 + h / 2 / M, lon0 + w / 2 / M / k)


def query(box, level):
    b = ",".join(f"{v:.5f}" for v in box)
    water = f'way[natural=water]({b});relation[natural=water]({b});way[waterway=river]({b});'
    green = f'way[leisure~"^(park|garden|common)$"]({b});'
    if level == "street":
        body = (f'way[highway]({b});way[railway=rail]({b});way[building]({b});{water}{green}'
                f'way[landuse~"^(grass|recreation_ground)$"]({b});')
    elif level == "district":
        body = (f'way[highway~"^(motorway|trunk|primary|secondary|tertiary)$"]({b});'
                f'way[railway=rail]({b});{water}{green}')
    else:  # overview
        body = f'way[highway~"^(motorway|trunk|primary)$"]({b});way[waterway=river]({b});'
    return f"[out:json][timeout:120];({body});out geom;"


def fetch(q):
    data = urllib.parse.urlencode({"data": q}).encode()
    for attempt in range(6):
        url = SERVERS[attempt % len(SERVERS)]
        try:
            req = urllib.request.Request(url, data, {"User-Agent": "dwc-map-build (github.com/RobWHickman/dwc)"})
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.load(r)["elements"]
        except Exception as e:
            print(f"  {url}: {e}; retrying", file=sys.stderr)
            time.sleep(15 * (attempt + 1))
    raise SystemExit("Overpass unavailable")


def rings(members):
    """Join a multipolygon's outer ways end to end into rings."""
    parts = [[(p["lat"], p["lon"]) for p in m["geometry"] if p] for m in members
             if m.get("role") == "outer" and m.get("geometry")]
    out = []
    while parts:
        ring = parts.pop()
        while ring and ring[0] != ring[-1]:
            for i, p in enumerate(parts):
                if p[0] == ring[-1]:
                    ring += parts.pop(i)[1:]
                elif p[-1] == ring[-1]:
                    ring += parts.pop(i)[::-1][1:]
                else:
                    continue
                break
            else:
                break
        out.append(ring)
    return out


def simplify(pts, tol):
    """Douglas-Peucker on (x, y) points."""
    if len(pts) < 3:
        return pts
    (ax, ay), (bx, by) = pts[0], pts[-1]
    dx, dy = bx - ax, by - ay
    length = math.hypot(dx, dy)
    best, idx = 0, 0
    for i in range(1, len(pts) - 1):
        x, y = pts[i]
        d = abs(dx * (ay - y) - dy * (ax - x)) / length if length else math.hypot(x - ax, y - ay)
        if d > best:
            best, idx = d, i
    if best <= tol:
        return [pts[0], pts[-1]]
    return simplify(pts[: idx + 1], tol)[:-1] + simplify(pts[idx:], tol)


def compile_map(elements, box):
    s, w, n, e = box
    k = math.cos(math.radians((s + n) / 2))
    scale = 1000 / ((e - w) * M * k)     # frame is 1000 units wide

    def project(line):
        pts = [(round((lon - w) * M * k * scale), round((n - lat) * M * scale)) for lat, lon in line]
        return [v for p in simplify(pts, 1.5) for v in p]

    layers = {x: [] for x in ("green", "water", "river", "building", "major", "street", "lane", "rail")}
    names = {}
    for el in elements:
        t = el.get("tags", {})
        if el["type"] == "relation":
            layers["water"] += [project(r) for r in rings(el.get("members", []))]
            continue
        line = [(p["lat"], p["lon"]) for p in el.get("geometry", []) if p]
        if len(line) < 2 or t.get("tunnel") == "yes" or t.get("area") == "yes":
            continue
        hw = t.get("highway", "")
        if "building" in t:
            layer = "building"
        elif t.get("natural") == "water":
            layer = "water"
        elif t.get("waterway") == "river":
            layer = "river"
        elif t.get("railway") == "rail":
            if t.get("service"):
                continue                 # sidings and yards only add clutter
            layer = "rail"
        elif hw.split("_")[0] in ("motorway", "trunk", "primary", "secondary", "tertiary"):
            layer = "major"
        elif hw in ("residential", "unclassified", "living_street", "pedestrian"):
            layer = "street"
        elif hw == "service":
            layer = "lane"
        elif hw:
            continue
        else:
            layer = "green"
        xy = project(line)
        layers[layer].append(xy)
        if layer in ("major", "street") and t.get("name"):
            for i in range(0, len(xy) - 2, 2):
                x1, y1, x2, y2 = xy[i : i + 4]
                mx, my = (x1 + x2) / 2, (y1 + y2) / 2
                if not (120 < mx < 880 and 180 < my < 1000 / ASPECT - 60):
                    continue
                size = math.hypot(x2 - x1, y2 - y1) * (2 if layer == "major" else 1)
                if size > names.get(t["name"], (0,))[0]:
                    names[t["name"]] = (size, round(mx), round(my), round(math.atan2(y2 - y1, x2 - x1), 3))
    picked = []
    for label, (size, x, y, a) in sorted(names.items(), key=lambda kv: -kv[1][0]):
        if size > 90 and all(math.hypot(x - q[1], y - q[2]) > 220 for q in picked):
            picked.append([label, x, y, a])
        if len(picked) == 5:             # deliberately few street names
            break
    return {"box": [round(v, 6) for v in box], "names": picked, **layers}


def main():
    taps = json.loads((ROOT / "public/taprooms.json").read_text())
    areas = {}
    for t in taps:
        areas.setdefault(t["slug"], []).append((t["lat"], t["lon"]))
    jobs = {slug: (pts, None) for slug, pts in areas.items()}
    # Overview leaves out Reading, which would shrink London to a corner.
    jobs["all"] = ([(t["lat"], t["lon"]) for t in taps if t["lon"] > -0.7], "overview")
    only = sys.argv[1:]
    out = ROOT / "public/maps"
    out.mkdir(parents=True, exist_ok=True)
    for slug, (pts, level) in jobs.items():
        if only and slug not in only:
            continue
        box = bbox(pts)
        level = level or ("street" if (box[2] - box[0]) * M <= 3500 else "district")
        drawing = compile_map(fetch(query(box, level)), box)
        drawing["level"] = level
        path = out / f"{slug}.json"
        path.write_text(json.dumps(drawing, separators=(",", ":")))
        print(f"{slug}: {level}, {path.stat().st_size // 1024} KB")
        time.sleep(5)


if __name__ == "__main__":
    main()
