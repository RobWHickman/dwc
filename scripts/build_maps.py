"""Turn regional OpenStreetMap extracts into compact per-area drawings in public/maps/."""
import json, math, pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
ASPECT = 390 / 500          # width / height of the map frame
# The overview keeps only the rivers people navigate London by.
THAMES = "River Thames"
LEA = {"River Lea", "River Lee", "River Lea or Lee", "River Lee Navigation", "River Lea Navigation", "Lee Navigation"}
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


def is_london(t):
    return t.get("boundary") == "administrative" and t.get("name") == "Greater London"


def clip(line, box):
    """The runs of a line that touch the box, so a map only carries its own stretch of boundary."""
    runs, run = [], []
    for a, b in zip(line, line[1:]):
        if overlaps([a, b], box):
            run = run or [a]
            run.append(b)
        elif run:
            runs.append(run)
            run = []
    return runs + [run] if run else runs


# The "other pubs" map: central London and a bit beyond, fine enough to zoom into.
CENTRAL = bbox([(51.51 - 0.117, -0.11), (51.51 + 0.117, -0.11)])
CENTRAL_WIDTH = 4000


def wanted(t, level):
    """Which features each level of detail draws. Water and green are handled as areas."""
    hw = t.get("highway", "")
    if level == "overview":
        named = t.get("waterway") in ("river", "canal") and t.get("name") in LEA | {THAMES}
        return hw.split("_")[0] in ("motorway", "trunk", "primary") or named
    if t.get("railway") == "rail" or t.get("waterway") == "river":
        return True
    if level in ("district", "central"):
        return hw.split("_")[0] in ("motorway", "trunk", "primary", "secondary", "tertiary")
    return bool(hw) or "building" in t or is_green(t)


def is_green(t):
    return t.get("leisure") in ("park", "garden", "common") or t.get("landuse") in ("grass", "recreation_ground")


def overlaps(line, box):
    s, w, n, e = box
    lats, lons = [p[0] for p in line], [p[1] for p in line]
    return max(lats) >= s and min(lats) <= n and max(lons) >= w and min(lons) <= e


def extract(files, jobs):
    """One pass over each regional extract, sharing features out between the area maps."""
    import osmium

    found = {slug: {} for slug in jobs}   # keyed by OSM id: extracts overlap at borders

    def share(key, line, tags, element):
        for slug, (box, level) in jobs.items():
            if key[0] == "a":
                keep = tags.get("natural") == "water" and level != "overview"
                keep = keep or (level != "overview" and is_green(tags))
            else:
                keep = wanted(tags, level)
            if keep and overlaps(line, box):
                found[slug][key] = element

    keys = osmium.filter.KeyFilter("highway", "building", "railway", "natural", "leisure", "landuse", "waterway", "boundary", "place")
    for path in files:
        print("reading", path, flush=True)
        for obj in osmium.FileProcessor(str(path)).with_areas().with_filter(keys):
            tags = {t.k: t.v for t in obj.tags}
            if obj.is_node():
                if tags.get("place") in ("suburb", "quarter") and "name" in tags and obj.location.valid():
                    at = [(obj.location.lat, obj.location.lon)]
                    for slug, (box, level) in jobs.items():
                        if level == "central" and overlaps(at, box):
                            found[slug][("n", obj.id)] = {"type": "place", "name": tags["name"], "at": at[0]}
                continue
            if obj.is_area() and is_london(tags):
                for i, ring in enumerate(obj.outer_rings()):
                    line = [(n.lat, n.lon) for n in ring]
                    for slug, (box, _) in jobs.items():
                        for j, run in enumerate(clip(line, box)):
                            found[slug][("b", i, j)] = {"type": "boundary", "geometry": run}
            elif obj.is_way():
                line = [(n.lat, n.lon) for n in obj.nodes if n.location.valid()]
                if len(line) > 1:
                    share(("w", obj.id), line, tags, {"type": "way", "tags": tags,
                          "geometry": [{"lat": a, "lon": b} for a, b in line]})
            elif obj.is_area() and (tags.get("natural") == "water" or (not obj.from_way() and is_green(tags))):
                for i, ring in enumerate(obj.outer_rings()):
                    line = [(n.lat, n.lon) for n in ring]
                    share(("a", obj.id, i), line, tags, {"type": "relation", "tags": tags,
                          "members": [{"role": "outer", "geometry": [{"lat": a, "lon": b} for a, b in line]}]})
    return {slug: list(v.values()) for slug, v in found.items()}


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


def compile_map(elements, box, level, width=1000):
    s, w, n, e = box
    k = math.cos(math.radians((s + n) / 2))
    scale = width / ((e - w) * M * k)    # frame is `width` units wide

    def project(line):
        pts = [(round((lon - w) * M * k * scale), round((n - lat) * M * scale)) for lat, lon in line]
        return [v for p in simplify(pts, 1.5) for v in p]

    layers = {x: [] for x in ("boundary", "green", "water", "river", "tributary", "building", "major", "street", "lane", "rail")}
    names, places = {}, []
    for el in elements:
        if el["type"] == "place":
            lat, lon = el["at"]
            places.append([el["name"], round((lon - w) * M * k * scale), round((n - lat) * M * scale)])
            continue
        if el["type"] == "boundary":
            layers["boundary"].append(project(el["geometry"]))
            continue
        t = el.get("tags", {})
        if el["type"] == "relation":
            layers["water" if t.get("natural") == "water" else "green"] += [project(r) for r in rings(el.get("members", []))]
            continue
        line = [(p["lat"], p["lon"]) for p in el.get("geometry", []) if p]
        if len(line) < 2 or t.get("tunnel") == "yes" or t.get("area") == "yes":
            continue
        hw = t.get("highway", "")
        if "building" in t:
            layer = "building"
        elif t.get("natural") == "water":
            continue                     # drawn from the assembled area
        elif level == "overview" and t.get("name") in LEA:
            layer = "tributary"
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
    return {"box": [round(v, 6) for v in box], "names": picked, "places": sorted(places), **layers}


def main():
    files = sorted(pathlib.Path(sys.argv[1]).glob("*.osm*"))
    if not files:
        raise SystemExit("usage: build_maps.py DIRECTORY_OF_OSM_EXTRACTS")
    taps = json.loads((ROOT / "public/taprooms.json").read_text())
    areas = {}
    for t in taps:
        areas.setdefault(t["slug"], []).append((t["lat"], t["lon"]))
    jobs = {}
    for slug, pts in areas.items():
        box = bbox(pts)
        jobs[slug] = (box, "street" if (box[2] - box[0]) * M <= 3500 else "district")
    # Overview leaves out Reading, which would shrink London to a corner.
    jobs["all"] = (bbox([(t["lat"], t["lon"]) for t in taps if t["lon"] > -0.7]), "overview")
    jobs["central"] = (CENTRAL, "central")
    out = ROOT / "public/maps"
    out.mkdir(parents=True, exist_ok=True)
    elements = extract(files, jobs)
    for slug, (box, level) in jobs.items():
        drawing = compile_map(elements[slug], box, level, CENTRAL_WIDTH if level == "central" else 1000)
        drawing["level"] = level
        if not any(drawing[x] for x in ("major", "street", "building", "river")):
            raise SystemExit(f"{slug}: nothing found, is a regional extract missing?")
        path = out / f"{slug}.json"
        path.write_text(json.dumps(drawing, separators=(",", ":")))
        print(f"{slug}: {level}, {path.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
