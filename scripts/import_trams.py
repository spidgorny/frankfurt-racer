"""Tram routes and their stops, for the moving trams. Visual and obstacle data, separate from the snapshots."""
import argparse
import json
import math
from pathlib import Path

import osmium

EAST, NORTH = 111320 * math.cos(math.radians(50)), 111320


def metres(a, b):
    return math.hypot((a[0] - b[0]) * EAST, (a[1] - b[1]) * NORTH)


class Routes(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.routes = []

    def relation(self, relation):
        tags = relation.tags
        if tags.get("type") != "route" or tags.get("route") != "tram" or "ref" not in tags:
            return
        ways = [m.ref for m in relation.members if m.type == "w" and not m.role.startswith("platform")]
        stops = [m.ref for m in relation.members if m.type == "n" and m.role.startswith("stop")]
        self.routes.append({"ref": tags["ref"], "from": tags.get("from", ""), "to": tags.get("to", ""),
                            "ways": ways, "stops": stops})


class Geometry(osmium.SimpleHandler):
    def __init__(self, ways, stops):
        super().__init__()
        self.wanted_ways, self.wanted_stops, self.ways, self.stops = ways, stops, {}, {}

    def node(self, node):
        if node.id in self.wanted_stops and node.location.valid():
            self.stops[node.id] = (node.location.lon, node.location.lat, node.tags.get("name", ""))

    def way(self, way):
        if way.id in self.wanted_ways and way.tags.get("railway") == "tram":
            self.ways[way.id] = [(n.ref, n.location.lon, n.location.lat) for n in way.nodes if n.location.valid()]


def stitch(ways):
    """The longest connected run of a route's ways, each turned to continue from the one before."""
    runs, run = [], []
    for way in ways:
        if not run:
            run = list(way)
            continue
        # The first way may have been taken backwards.
        if run[-1][0] not in (way[0][0], way[-1][0]) and run[0][0] in (way[0][0], way[-1][0]):
            run.reverse()
        if way[0][0] == run[-1][0]:
            run += way[1:]
        elif way[-1][0] == run[-1][0]:
            run += way[::-1][1:]
        else:
            runs.append(run)
            run = list(way)
    runs.append(run)
    return max(runs, key=lambda r: sum(metres(a[1:], b[1:]) for a, b in zip(r, r[1:])), default=[])


def distances_of(line, stops):
    """Metres along the line at which the tram stops, with the stop's name."""
    found = []
    for lon, lat, name in stops:
        best, at, walked = 30.0, None, 0.0
        for a, b in zip(line, line[1:]):
            dx, dy = (b[0] - a[0]) * EAST, (b[1] - a[1]) * NORTH
            length = math.hypot(dx, dy)
            if length:
                t = max(0, min(1, ((lon - a[0]) * EAST * dx + (lat - a[1]) * NORTH * dy) / length ** 2))
                gap = math.hypot((lon - a[0]) * EAST - dx * t, (lat - a[1]) * NORTH - dy * t)
                if gap < best:
                    best, at = gap, walked + length * t
            walked += length
        if at is not None:
            found.append([round(at, 1), name])
    return sorted(found)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pbf", type=Path)
    parser.add_argument("--output", type=Path, default=Path("public/data/trams.json"))
    args = parser.parse_args()
    routes = Routes()
    routes.apply_file(str(args.pbf))
    geometry = Geometry({w for r in routes.routes for w in r["ways"]}, {s for r in routes.routes for s in r["stops"]})
    geometry.apply_file(str(args.pbf), locations=True, idx="flex_mem")
    lines = {}
    for route in routes.routes:
        line = [point[1:] for point in stitch([geometry.ways[w] for w in route["ways"] if w in geometry.ways])]
        if len(line) < 2:
            continue
        stops = distances_of(line, [geometry.stops[s] for s in route["stops"] if s in geometry.stops])
        if len(stops) < 2:
            continue
        lines.setdefault(route["ref"], []).append({
            "ref": route["ref"], "to": route["to"] or stops[-1][1],
            "line": [[round(lon, 6), round(lat, 6)] for lon, lat in line], "stops": stops})
    result = []
    for ref in sorted(lines):
        # One variant for each direction: the fullest one towards each of two destinations.
        kept = {}
        for route in sorted(lines[ref], key=lambda r: (-len(r["stops"]), r["to"])):
            if len(kept) < 2:
                kept.setdefault(route["to"], route)
        result += kept.values()
    args.output.write_text(json.dumps({"source": args.pbf.name, "routes": result}, ensure_ascii=False, separators=(",", ":")))
    print(f"{len(result)} route directions of {len(lines)} lines -> {args.output} ({args.output.stat().st_size // 1024} kB)")


if __name__ == "__main__":
    main()
