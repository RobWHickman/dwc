"""data/taprooms.csv -> public/taprooms.json (run after editing the CSV)."""
import csv, json, re, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
TITLE = {"fullers": "Fuller's", "against the grain": "Against the Grain", "brewdog": "BrewDog", "40ft": "40ft", "salt": "SALT"}


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def name(r, repeated):
    if r["print_name"]:
        return " ".join(r["print_name"].replace("\\n", " ").split())
    base = TITLE.get(r["brewery"], r["brewery"].title().replace("'S", "'s").replace(" And ", " & "))
    extra = r["pub"] or (r["taproom"] if r["brewery"] in repeated else "")
    return f"{base} · {extra.title()}" if extra else base


rows = list(csv.DictReader(open(ROOT / "data/taprooms.csv")))
# The passport page number is unique and stable within an edition, so it is the tick ID.
assert len({r["page"] for r in rows}) == len(rows)
brands = [r["brewery"] for r in rows]
repeated = {b for b in brands if brands.count(b) > 1}
out = [{"id": int(r["page"]), "name": name(r, repeated), "area": r["cluster"], "slug": slug(r["cluster"]),
        "lat": float(r["lat"]), "lon": float(r["lon"]), "postcode": r["postcode"]} for r in rows]
(ROOT / "public/taprooms.json").write_text(json.dumps(out, separators=(",", ":")))
print(len(out), "taprooms,", len({o["slug"] for o in out}), "areas")
