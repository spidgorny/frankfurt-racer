"""Adds real roof shapes to the bundled cities from the Hessen LoD2 building model.

Data: 3D-Gebäudemodell LoD2, © Hessische Verwaltung für Bodenmanagement und Geoinformation,
Datenlizenz Deutschland – Namensnennung – Version 2.0, served as INSPIRE WFS.

Only roof polygons are kept (walls are derived from their edges in the game), and each one is
attached to the OpenStreetMap footprint under it, so collisions and challenges are unaffected.
Raw responses are cached in .local/lod2/.

    python3 scripts/import_lod2.py [city ...]
"""
import json
import math
import re
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".local" / "lod2"
WFS = ("https://inspire-hessen.de/ows/services/org.2.ef07833e-78a6-4c2c-a895-e31de788aac3_wfs"
       "?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=bu-core3d:Building"
       "&NAMESPACES=xmlns(bu-core3d,http://inspire.ec.europa.eu/schemas/bu-core3d/4.0)"
       "&SRSNAME=urn:ogc:def:crs:EPSG::7423")
CITIES = ["frankfurt", "offenbach", "hanau", "darmstadt", "wiesbaden", "bad-homburg"]
LIMIT = 2000
NS = {"gml": "http://www.opengis.net/gml/3.2", "bu": "http://inspire.ec.europa.eu/schemas/bu-core3d/4.0",
      "base": "http://inspire.ec.europa.eu/schemas/bu-base/4.0", "wfs": "http://www.opengis.net/wfs/2.0"}
XLINK = "{http://www.w3.org/1999/xlink}href"


def fetch(city, south, west, north, east):
    """Yields the XML of every building in the area, splitting it while the response is full."""
    path = CACHE / city / f"{south:.5f}_{west:.5f}_{north:.5f}_{east:.5f}.xml"
    if path.exists():
        data = path.read_bytes()
    else:
        url = f"{WFS}&COUNT={LIMIT}&BBOX={south},{west},{north},{east},urn:ogc:def:crs:EPSG::4326"
        for attempt in range(4):
            try:
                with urllib.request.urlopen(url, timeout=180) as response:
                    data = response.read()
                root = ET.fromstring(data)
                if not root.tag.endswith("FeatureCollection"):
                    raise ValueError(data[:300])
                break
            except Exception:
                if attempt == 3:
                    raise
                time.sleep(5 * (attempt + 1))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        time.sleep(.3)
    root = ET.fromstring(data)
    if len(root.findall("wfs:member", NS)) >= LIMIT:
        lat, lon = (south + north) / 2, (west + east) / 2
        for box in ((south, west, lat, lon), (south, lon, lat, east), (lat, west, north, lon), (lat, lon, north, east)):
            yield from fetch(city, *box)
    else:
        yield root


def surfaces(element, project):
    """Outer rings of a building's own LoD2 surfaces in local metres, without the closing point."""
    rings = []
    for geometry in element.findall("bu:geometry3DLoD2", NS):
        for polygon in geometry.iter(f"{{{NS['gml']}}}Polygon"):
            text = polygon.findtext("gml:exterior/gml:LinearRing/gml:posList", namespaces=NS)
            if not text:
                continue
            values = [float(v) for v in text.split()]
            rings.append([(*project(values[i], values[i + 1]), values[i + 2])
                          for i in range(0, len(values) - 3, 3)])
    return rings


def normal(ring):
    """Newell's method in (x, height, z); the length is twice the area."""
    nx = ny = nz = 0.0
    for i, (x, z, h) in enumerate(ring):
        x2, z2, h2 = ring[(i + 1) % len(ring)]
        nx += (h - h2) * (z + z2)
        ny += (z - z2) * (x + x2)
        nz += (x - x2) * (h + h2)
    return nx, ny, nz


def roofs_of(element, project):
    rings = surfaces(element, project)
    if not rings:
        return []
    ground = min(p[2] for ring in rings for p in ring)
    roofs = []
    for ring in rings:
        nx, ny, nz = normal(ring)
        length = math.hypot(nx, ny, nz)
        # Walls are vertical; the ground plate lies at the lowest point.
        if length < 2 or abs(ny) / length < .1 or max(p[2] for p in ring) - ground < 1:
            continue
        clean = []
        for x, z, h in ring:
            point = (round(x * 10), round(z * 10), max(5, round((h - ground) * 10)))
            if not clean or clean[-1] != point:
                clean.append(point)
        if len(clean) > 2 and clean[0] == clean[-1]:
            clean.pop()
        area = abs(flat_area(clean)) / 100
        if len(clean) < 3 or area < 1.5:
            continue
        # One winding everywhere, so the game can tell which side of an edge is outside.
        if flat_area(clean) < 0:
            clean.reverse()
        roofs.append(clean)
    return roofs


def flat_area(ring):
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1])) / 2


def inside(x, z, ring):
    hit = False
    for a, b in zip(ring, ring[-1:] + ring[:-1]):
        if (a[1] > z) != (b[1] > z) and x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]:
            hit = not hit
    return hit


def number(text):
    match = re.match(r"\s*(\d+(\.\d+)?)", text or "")
    return float(match[1]) if match else 0


def footprints(buildings):
    """The footprints the game draws: outlines replaced by mapped parts are left out."""
    parts = [b for b in buildings if b["tags"].get("building:part", "no") != "no"]
    part_ids = {b["id"] for b in parts}
    for b in buildings:
        if b["id"] not in part_ids and any(
                inside(*p["outer"][0], outline["outer"]) for part in parts for p in part["polygons"]
                for outline in b["polygons"]):
            continue
        # Raised structures such as walkways keep their mapped shape.
        if number(b["tags"].get("min_height")) or number(b["tags"].get("building:min_level")):
            continue
        yield b


def match(buildings, roofs):
    cells, areas = {}, {}
    for b in footprints(buildings):
        for polygon in b["polygons"]:
            xs, zs = [p[0] for p in polygon["outer"]], [p[1] for p in polygon["outer"]]
            box = (min(xs), min(zs), max(xs), max(zs))
            for cx in range(int(box[0] // 64), int(box[2] // 64) + 1):
                for cz in range(int(box[1] // 64), int(box[3] // 64) + 1):
                    cells.setdefault((cx, cz), []).append((b["id"], polygon, box))
        areas[b["id"]] = sum(abs(flat_area(p["outer"][:-1])) - sum(abs(flat_area(h[:-1])) for h in p["holes"])
                             for p in b["polygons"])
    matched = {}
    for ring in roofs:
        points = [(x / 10, z / 10) for x, z, _ in ring]
        x, z = sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points)
        for bid, polygon, box in cells.get((int(x // 64), int(z // 64)), []):
            # A roof reaching well past the footprint would be drawn where the car can drive.
            if (inside(x, z, polygon["outer"]) and not any(inside(x, z, h) for h in polygon["holes"])
                    and all(box[0] - 2.5 <= px <= box[2] + 2.5 and box[1] - 2.5 <= pz <= box[3] + 2.5
                            for px, pz in points)):
                matched.setdefault(bid, []).append(ring)
                break
    # Partial matches would leave holes, so those buildings keep the OpenStreetMap shape.
    return {bid: [[v for point in ring for v in point] for ring in rings] for bid, rings in matched.items()
            if .7 <= sum(abs(flat_area(r)) / 100 for r in rings) / max(areas[bid], 1) <= 1.5}


def import_city(city):
    data = json.loads((ROOT / "public" / "data" / f"{city}.json").read_text())
    west, south, east, north = data["bbox"]
    lon0, lat0 = data["origin"]
    scale = 111320 * math.cos(math.radians(lat0))

    def project(lat, lon):
        return (lon - lon0) * scale, -(lat - lat0) * 111320

    seen, roofs = set(), []
    step = .006
    cols, rows = math.ceil((east - west) / step), math.ceil((north - south) / step)
    for i in range(cols):
        for j in range(rows):
            box = (south + j * step, west + i * step, min(north, south + (j + 1) * step), min(east, west + (i + 1) * step))
            for root in fetch(city, *box):
                for tag in ("Building", "BuildingPart"):
                    for element in root.iter(f"{{{NS['bu']}}}{tag}"):
                        key = element.get(f"{{{NS['gml']}}}id")
                        nature = [n.get(XLINK, "") for n in element.findall("base:buildingNature", NS)]
                        if key in seen or any(n.endswith("bruecke") for n in nature):
                            continue
                        seen.add(key)
                        roofs += roofs_of(element, project)
        print(f"{city}: column {i + 1}/{cols}, {len(seen)} LoD2 objects", flush=True)
    matched = match(data["buildings"], roofs)
    payload = {
        "version": data["version"],
        "source": "3D-Gebäudemodell LoD2 (INSPIRE HE Gebäude - 3D LoD2)",
        "attribution": "© Hessische Verwaltung für Bodenmanagement und Geoinformation",
        "license": "dl-de/by-2-0",
        "retrieved": time.strftime("%Y-%m-%d"),
        "buildings": matched,
    }
    out = ROOT / "public" / "data" / f"{city}-lod2.json"
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    print(f"{city}: {len(matched)}/{len(data['buildings'])} footprints got LoD2 roofs, {out.stat().st_size >> 10} KiB")


if __name__ == "__main__":
    for name in sys.argv[1:] or CITIES:
        import_city(name)
