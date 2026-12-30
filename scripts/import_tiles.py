"""Slice a Geofabrik PBF into z15 map tiles that the game streams from MongoDB or disk.

    .venv/bin/python scripts/import_tiles.py .local/pbf/hessen.osm.pbf --source-url <url>
    npm run tiles:load
"""
import argparse
import collections
import hashlib
import json
import math
import pathlib
import osmium

from import_osm import (ARTERIALS, CITIES, ROAD_TYPES, Areas, Extract, PLACE_KEYS, GREEN, Props, Water, clip)

# Greater Frankfurt: [west, south, east, north].
COVERAGE = [8.47, 50.01, 8.80, 50.23]
ZOOM = 15
COUNT = 2 ** ZOOM
# The frame the shared handlers measure in; tiles themselves store longitude and latitude.
ORIGIN = CITIES["frankfurt"][2]
EAST = 111320 * math.cos(math.radians(ORIGIN[1]))


def tile_at(lon, lat):
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * COUNT
    return int((lon + 180) / 360 * COUNT), int(y)


def tile_bounds(x, y):
    lon = lambda n: n / COUNT * 360 - 180
    lat = lambda n: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * n / COUNT))))
    return [lon(x), lat(y + 1), lon(x + 1), lat(y)]


def lonlat(point):
    return [round(ORIGIN[0] + point[0] / EAST, 7), round(ORIGIN[1] - point[1] / 111320, 7)]


def tile_of(point):
    return tile_at(*lonlat(point))


def tile_rect(x, y):
    """The tile in the handlers' metres: [minX, minZ, maxX, maxZ]."""
    west, south, east, north = tile_bounds(x, y)
    return [(west - ORIGIN[0]) * EAST, -(north - ORIGIN[1]) * 111320,
            (east - ORIGIN[0]) * EAST, -(south - ORIGIN[1]) * 111320]


class TileExtract(Extract):
    # Motorways too: the area around the car draws every road it can be driven on.
    road_types = ROAD_TYPES | ARTERIALS

    def flush(self, ident, refs, tags):
        if not tags.get("name") and tags.get("ref"):
            tags = {**tags, "name": tags["ref"]}
        super().flush(ident, refs, tags)


class Districts(osmium.SimpleHandler):
    """Names for places a player can spawn in."""

    def __init__(self, area):
        super().__init__()
        self.area_of, self.found = area, []

    def node(self, node):
        tags = node.tags
        if (tags.get("place") in {"suburb", "quarter", "town", "village"} and tags.get("name")
                and node.location.valid() and self.area_of.inside(node.location.lon, node.location.lat)):
            self.found.append([tags["name"][:40], round(node.location.lon, 7), round(node.location.lat, 7)])


def lod2_by_building(data_dir):
    """The LoD2 roofs of the bundled cities as [lon, lat, height in decimetres] corners."""
    roofs = {}
    for slug, (_, _, origin) in CITIES.items():
        path = data_dir / f"{slug}-lod2.json"
        if not path.exists():
            continue
        east = 111320 * math.cos(math.radians(origin[1]))
        for ident, rings in json.loads(path.read_text())["buildings"].items():
            roofs[ident] = [[v for i in range(0, len(flat) - 2, 3)
                             for v in (round(origin[0] + flat[i] / 10 / east, 7),
                                       round(origin[1] - flat[i + 1] / 10 / 111320, 7), flat[i + 2])]
                            for flat in rings]
    return roofs


def slice_tiles(extract, props, areas, water, districts, roofs, first, last):
    tiles = {(x, y): {"x": x, "y": y, "nodes": {}, "roads": [], "buildings": [], "barriers": [],
                      "restrictions": [], "water": [], "green": [], "parking": [], "tram": [], "cycle": [],
                      "objects": [], "places": [], "districts": [], "lod2": {}}
             for x in range(first[0], last[0] + 1) for y in range(first[1], last[1] + 1)}

    for road in extract.roads:
        run, current = [], None
        for a, b in zip(road["nodes"], road["nodes"][1:]):
            p, q = extract.nodes[a], extract.nodes[b]
            key = tile_of([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])
            if key != current:
                if current in tiles and run:
                    tiles[current]["roads"].append({"id": road["id"], "nodes": run, "tags": road["tags"]})
                run, current = [a], key
            run.append(b)
        if current in tiles and run:
            tiles[current]["roads"].append({"id": road["id"], "nodes": run, "tags": road["tags"]})
    for tile in tiles.values():
        for road in tile["roads"]:
            for node in road["nodes"]:
                tile["nodes"][node] = lonlat(extract.nodes[node])

    ring = lambda points: [lonlat(p) for p in points]
    for building in extract.buildings:
        key = tile_of(building["polygons"][0]["outer"][0])
        if key not in tiles:
            continue
        tiles[key]["buildings"].append({**building, "polygons": [
            {"outer": ring(p["outer"]), "holes": [ring(h) for h in p["holes"]]} for p in building["polygons"]]})
        if building["id"] in roofs:
            tiles[key]["lod2"][building["id"]] = roofs[building["id"]]

    points = lambda items, name, keep: [
        tiles[tile_of(point)][name].append(keep(item)) for item in items
        for point in [item if name == "barriers" else item[1:3]] if tile_of(point) in tiles]
    points(extract.barriers, "barriers", lonlat)
    points(props.objects, "objects", lambda o: [o[0], *lonlat(o[1:3]), *o[3:]])
    points(props.places, "places", lambda o: [o[0], *lonlat(o[1:3]), *o[3:]])
    for name, lon, lat in districts:
        if tile_at(lon, lat) in tiles:
            tiles[tile_at(lon, lat)]["districts"].append([name, lon, lat])
    for restriction in extract.restrictions:
        if restriction[1] in extract.nodes:
            key = tile_of(extract.nodes[restriction[1]])
            if key in tiles:
                tiles[key]["restrictions"].append(restriction)

    for name, lines in (("tram", props.tram), ("cycle", props.cycle)):
        for line in lines:
            run, current = [], None
            for a, b in zip(line, line[1:]):
                key = tile_of([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])
                if key != current:
                    if current in tiles and run:
                        tiles[current][name].append(ring(run))
                    run, current = [a], key
                run.append(b)
            if current in tiles and run:
                tiles[current][name].append(ring(run))

    def touched(outline):
        xs, zs = [p[0] for p in outline], [p[1] for p in outline]
        (ax, ay), (bx, by) = tile_of([min(xs), min(zs)]), tile_of([max(xs), max(zs)])
        return [(x, y) for x in range(max(ax, first[0]), min(bx, last[0]) + 1)
                for y in range(max(ay, first[1]), min(by, last[1]) + 1)]

    for name, outlines in (("green", areas.green), ("parking", areas.parking)):
        for outline in outlines:
            for key in touched(outline):
                part = clip(outline, tile_rect(*key))
                if len(part) > 2:
                    tiles[key][name].append(ring(part))

    for polygon in water:
        for key in touched(polygon["outer"]):
            rect = tile_rect(*key)
            closed = lambda outline: clip(outline[:-1], rect)
            outer = closed(polygon["outer"])
            if len(outer) < 3:
                continue
            holes = [closed(h) for h in polygon["holes"]]
            tiles[key]["water"].append({"outer": ring(outer + outer[:1]),
                                        "holes": [ring(h + h[:1]) for h in holes if len(h) > 2]})
    return tiles


def spawn_areas(tiles, districts, first, last):
    """Tile corners whose surrounding 4x4 block is fully imported and built up enough to race in."""
    found = []
    for x in range(first[0] + 2, last[0]):
        for y in range(first[1] + 2, last[1]):
            block = [tiles[(x + dx, y + dy)] for dx in range(-2, 2) for dy in range(-2, 2)]
            if (sum(len(r["nodes"]) - 1 for t in block for r in t["roads"]) < 1500
                    or sum(len(t["buildings"]) for t in block) < 600):
                continue
            west, _, _, north = tile_bounds(x, y)
            nearest = min(districts, key=lambda d: math.hypot((d[1] - west) * EAST, (d[2] - north) * 111320))
            found.append([x, y, nearest[0]])
    return found


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("pbf", type=pathlib.Path)
    parser.add_argument("--source-url", required=True)
    parser.add_argument("--out", type=pathlib.Path, default=pathlib.Path(".local/tiles"))
    parser.add_argument("--data", type=pathlib.Path, default=pathlib.Path("public/data"))
    args = parser.parse_args()
    digest = hashlib.file_digest(args.pbf.open("rb"), "sha256").hexdigest()
    timestamp = osmium.io.Reader(str(args.pbf)).header().get("osmosis_replication_timestamp") or "unknown"
    source = {"provider": "Geofabrik GmbH", "source": args.source_url, "sha256": digest,
              "timestamp": timestamp, "importer": "scripts/import_tiles.py v1"}

    first = tile_at(COVERAGE[0], COVERAGE[3])
    last = tile_at(COVERAGE[2], COVERAGE[1])
    bbox = [tile_bounds(first[0], last[1])[0], tile_bounds(first[0], last[1])[1],
            tile_bounds(last[0], first[1])[2], tile_bounds(last[0], first[1])[3]]

    def apply(handler, **options):
        handler.apply_file(str(args.pbf), locations=True, idx="flex_mem", **options)
        return handler

    print("roads and buildings", flush=True)
    extract = apply(TileExtract(bbox, ORIGIN))
    area = Extract(bbox, ORIGIN)
    print("street furniture", flush=True)
    props = apply(Props(area))
    areas = apply(Areas(props), filters=[osmium.filter.KeyFilter(*PLACE_KEYS, *GREEN, "man_made")])
    print("water and names", flush=True)
    water = apply(Water(area)).polygons
    districts = apply(Districts(area), filters=[osmium.filter.KeyFilter("place")]).found
    print("tiles", flush=True)
    tiles = slice_tiles(extract, props, areas, water, districts, lod2_by_building(args.data), first, last)

    sizes = collections.Counter()
    for (x, y), tile in tiles.items():
        tile = {**tile, "timestamp": timestamp, "source": source}
        body = json.dumps(tile, separators=(",", ":"), ensure_ascii=False, sort_keys=True)
        release = hashlib.sha256(body.encode()).hexdigest()[:16]
        target = args.out / str(x) / f"{y}.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps({**tile, "release": release}, separators=(",", ":"), ensure_ascii=False))
        sizes["bytes"] += len(body)
    spawns = spawn_areas(tiles, districts, first, last)
    (args.data / "areas.json").write_text(json.dumps(spawns, separators=(",", ":"), ensure_ascii=False))
    print(f"{len(tiles)} tiles, {sizes['bytes'] / 1e6:.0f} MB, {len(spawns)} spawn areas")


if __name__ == "__main__":
    main()
