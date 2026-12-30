"""Reproduce curated ODbL snapshots from a Geofabrik Hessen PBF. No tile APIs."""
import argparse
import hashlib
import json
import math
import pathlib
import osmium

CITIES = {
    "frankfurt": ("Frankfurt am Main", [8.661, 50.099, 8.701, 50.123], [8.681, 50.111]),
    "offenbach": ("Offenbach am Main", [8.75, 50.095, 8.78, 50.111], [8.765, 50.103]),
    "hanau": ("Hanau", [8.903, 50.125, 8.931, 50.141], [8.917, 50.133]),
    "darmstadt": ("Darmstadt", [8.637, 49.863, 8.667, 49.881], [8.652, 49.872]),
    "wiesbaden": ("Wiesbaden", [8.226, 50.071, 8.256, 50.087], [8.241, 50.079]),
    "bad-homburg": ("Bad Homburg", [8.603, 50.219, 8.633, 50.235], [8.618, 50.227]),
}
# The drivable region between the cities, in Frankfurt's local metres.
REGION = [8.2, 49.85, 8.97, 50.25]
ARTERIALS = {"motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link"}
ROAD_TYPES = {"primary", "secondary", "tertiary", "unclassified", "residential",
              "living_street", "primary_link", "secondary_link", "tertiary_link"}
ROAD_TAGS = {"highway", "name", "access", "vehicle", "motor_vehicle", "motorcar",
             "oneway", "junction", "bridge", "tunnel", "layer", "lanes", "width",
             "access:conditional", "motor_vehicle:conditional", "motorcar:conditional",
             "surface", "cycleway", "cycleway:left", "cycleway:right", "cycleway:both"}
BUILDING_TAGS = {"building", "building:part", "height", "min_height", "building:levels",
                 "building:min_level", "roof:shape", "roof:height", "roof:levels", "name",
                 "building:colour", "roof:colour"}
# Only barriers that physically stop a car. Walls and fences stay open so courtyards remain drivable.
BARRIERS = {"bollard", "block", "jersey_barrier"}
CAR_ACCESS = {"yes", "permissive", "designated"}


def solid_barrier(tags):
    if tags.get("barrier") not in BARRIERS or tags.get("bollard") in {"removable", "rising", "flexible"}:
        return False
    return next((tags.get(k) for k in ("motorcar", "motor_vehicle", "vehicle") if tags.get(k)), None) not in CAR_ACCESS


class Extract(osmium.SimpleHandler):
    road_types = ROAD_TYPES

    def __init__(self, bbox, origin):
        super().__init__()
        self.bbox, self.origin = bbox, origin
        self.nodes, self.roads, self.buildings = {}, [], []
        self.barriers, self.restrictions = [], []

    def node(self, node):
        if "barrier" in node.tags and node.location.valid():
            lon, lat = node.location.lon, node.location.lat
            if self.inside(lon, lat) and solid_barrier(node.tags):
                self.barriers.append(self.point(lon, lat))

    def relation(self, relation):
        tags = relation.tags
        if tags.get("type") != "restriction" or "motorcar" in tags.get("except", ""):
            return
        kind = tags.get("restriction:motorcar") or tags.get("restriction", "")
        if not kind.startswith(("no_", "only_")) or kind == "no_u_turn":
            return
        roles = {}
        for member in relation.members:
            roles.setdefault(member.role, []).append((member.type, str(member.ref)))
        via = roles.get("via", [])
        # Restrictions routed through a via *way* are rare and outside this ruleset.
        if len(via) != 1 or via[0][0] != "n":
            return
        for _, start in roles.get("from", []):
            for _, end in roles.get("to", []):
                self.restrictions.append([start, via[0][1], end, "only" if kind.startswith("only_") else "no"])

    def inside(self, lon, lat):
        a, b, c, d = self.bbox
        return a <= lon <= c and b <= lat <= d

    def point(self, lon, lat):
        return [round((lon - self.origin[0]) * 111320 * math.cos(math.radians(self.origin[1])), 2),
                round(-(lat - self.origin[1]) * 111320, 2)]

    def way(self, way):
        tags = dict(way.tags)
        if solid_barrier(tags):
            self.barrier_line(way)
        if tags.get("highway") not in self.road_types:
            return
        # Use the most specific access override, and exclude conditional access:
        # time-dependent restrictions are outside this fixed arcade ruleset.
        access = next((tags[k] for k in ("motorcar", "motor_vehicle", "vehicle", "access")
                       if k in tags), "yes")
        if access not in {"yes", "permissive", "designated"}:
            return
        if any("conditional" in k for k in tags):
            return
        try:
            coords = [(n.ref, n.lon, n.lat) for n in way.nodes]
        except osmium.InvalidLocationError:
            return
        # Keep only complete segments inside the rectangle, never invent clipped joins.
        run = []
        for ref, lon, lat in coords:
            if self.inside(lon, lat):
                self.nodes[str(ref)] = self.point(lon, lat)
                run.append(str(ref))
            else:
                self.flush(way.id, run, tags)
                run = []
        self.flush(way.id, run, tags)

    def barrier_line(self, way):
        points = [self.point(n.lon, n.lat) for n in way.nodes
                  if n.location.valid() and self.inside(n.lon, n.lat)]
        for (ax, az), (bx, bz) in zip(points, points[1:]):
            steps = max(1, math.ceil(math.hypot(bx - ax, bz - az) / 1.6))
            self.barriers += [[round(ax + (bx - ax) * i / steps, 2), round(az + (bz - az) * i / steps, 2)]
                              for i in range(steps + 1)]

    def flush(self, ident, refs, tags):
        if len(refs) > 1:
            self.roads.append({"id": str(ident), "nodes": refs,
                               "tags": {k: v for k, v in tags.items() if k in ROAD_TAGS}})

    def area(self, area):
        tags = dict(area.tags)
        if not (tags.get("building") not in {None, "no"} or
                tags.get("building:part") not in {None, "no"}):
            return
        polygons = []
        try:
            for outer in area.outer_rings():
                ring = [(n.lon, n.lat) for n in outer]
                if not all(self.inside(lon, lat) for lon, lat in ring):
                    continue
                holes = [[self.point(n.lon, n.lat) for n in inner]
                         for inner in area.inner_rings(outer)]
                polygons.append({"outer": [self.point(lon, lat) for lon, lat in ring],
                                 "holes": holes})
        except osmium.InvalidLocationError:
            return
        if polygons:
            self.buildings.append({"id": ("w" if area.from_way() else "r") + str(area.orig_id()),
                                   "tags": {k: v for k, v in tags.items() if k in BUILDING_TAGS},
                                   "polygons": polygons})


BUSINESS_AMENITIES = {"restaurant", "cafe", "bar", "pub", "fast_food", "bank", "pharmacy", "cinema",
                      "theatre", "nightclub", "library"}
GREEN = {"leisure": {"park", "garden", "playground"},
         "landuse": {"grass", "village_green", "recreation_ground", "cemetery", "forest"},
         "natural": {"wood"}}
PLACE_KEYS = ("amenity", "tourism", "shop", "office", "craft", "historic")


def place_kind(tags):
    """Objects shown in the world: a named facade sign or a small roadside object."""
    name = (tags.get("name") or tags.get("brand") or "").strip()[:40]
    amenity, tourism = tags.get("amenity"), tags.get("tourism")
    if tourism == "museum" and name:
        return "museum", name
    if amenity == "charging_station":
        return "charging", None
    if amenity == "fuel":
        return "fuel", None
    # Stolpersteine are tiny pavement plaques, not monuments.
    if tags.get("historic") in {"memorial", "monument"} and tags.get("memorial") != "stolperstein":
        return "memorial", None
    if tourism == "artwork":
        return "artwork", None
    if name and (tourism == "attraction" or tags.get("historic") in {"castle", "church", "city_gate", "tower", "building"}
                 or tags.get("man_made") == "tower" or amenity in {"townhall", "theatre"}
                 or (amenity == "place_of_worship" and "wikipedia" in tags)):
        return "landmark", name
    if amenity == "fountain":
        return "fountain", None
    if name and ("shop" in tags or "office" in tags or "craft" in tags
                 or amenity in BUSINESS_AMENITIES or tourism in {"hotel", "hostel"}):
        return "business", name
    return None, None


class Props(osmium.SimpleHandler):
    """Street furniture, signs, places and tram tracks. Visual only, so it never changes a snapshot version."""

    def __init__(self, area):
        super().__init__()
        self.area_of = area
        self.objects, self.speeds, self.places, self.tram, self.cycle = [], [], [], [], []

    def poi(self, tags, lon, lat):
        kind, name = place_kind(tags)
        if not kind:
            return
        x, z = self.area_of.point(lon, lat)
        if name is None:
            if all(other != kind or math.hypot(x - px, z - pz) > 3 for other, px, pz, *_ in self.objects):
                self.objects.append([kind, x, z])
        # The same place is often mapped both as a node and as a building.
        elif all(other != name or math.hypot(x - px, z - pz) > 30 for _, px, pz, other in self.places):
            self.places.append([kind, x, z, name])

    def node(self, node):
        tags = node.tags
        if not len(tags) or not node.location.valid():
            return
        lon, lat = node.location.lon, node.location.lat
        if not self.area_of.inside(lon, lat):
            return
        self.poi(tags, lon, lat)
        highway = tags.get("highway")
        kind = {"traffic_signals": "signal", "crossing": "crossing", "stop": "stop", "give_way": "give_way",
                "bus_stop": "bus_stop", "street_lamp": "lamp"}.get(highway)
        if kind == "crossing" and tags.get("crossing") == "unmarked":
            return
        if kind is None:
            if tags.get("natural") == "tree":
                kind = "tree"
            elif tags.get("amenity") in {"bench", "waste_basket", "post_box"}:
                kind = tags.get("amenity")
            elif tags.get("emergency") == "fire_hydrant":
                kind = "hydrant"
            elif "traffic_sign" in tags:
                kind = "sign"
        if kind:
            self.objects.append([kind, *self.area_of.point(lon, lat)])

    def lines(self, way, target):
        run = []
        for node in way.nodes:
            if node.location.valid() and self.area_of.inside(node.lon, node.lat):
                run.append(self.area_of.point(node.lon, node.lat))
                continue
            if len(run) > 1:
                target.append(run)
            run = []
        if len(run) > 1:
            target.append(run)

    def way(self, way):
        if way.tags.get("railway") == "tram" and way.tags.get("tunnel", "no") == "no":
            self.lines(way, self.tram)
        if way.tags.get("highway") == "cycleway" and way.tags.get("tunnel", "no") == "no" and "bridge" not in way.tags:
            self.lines(way, self.cycle)
        speed = way.tags.get("maxspeed", "")
        if way.tags.get("highway") not in ROAD_TYPES or not speed.isdigit():
            return
        nodes = [n for n in way.nodes if n.location.valid() and self.area_of.inside(n.lon, n.lat)]
        if len(nodes) < 2:
            return
        a, b = (self.area_of.point(n.lon, n.lat) for n in nodes[len(nodes) // 2 - 1:len(nodes) // 2 + 1])
        x, z = round((a[0] + b[0]) / 2, 2), round((a[1] + b[1]) / 2, 2)
        # Split ways repeat the same limit; keep one sign per 150 m.
        if all(value != int(speed) or math.hypot(x - px, z - pz) > 150 for px, pz, value in self.speeds):
            self.speeds.append((x, z, int(speed)))
            self.objects.append(["speed", x, z, int(speed)])


class Areas(osmium.SimpleHandler):
    """Parks and places mapped as outlines rather than points."""

    def __init__(self, props):
        super().__init__()
        self.props, self.area_of, self.green, self.parking = props, props.area_of, [], []

    def area(self, area):
        tags = area.tags
        green = any(tags.get(key) in values for key, values in GREEN.items())
        # Underground and multi-storey car parks aren't open surfaces to drive on.
        parking = (tags.get("amenity") == "parking" and "building" not in tags
                   and tags.get("parking", "surface") in {"surface", "lane", "street_side"})
        if not green and not parking and not place_kind(tags)[0]:
            return
        try:
            for outer in area.outer_rings():
                ring = [(n.lon, n.lat) for n in outer][:-1]
                if green or parking:
                    clipped = clip(ring, self.area_of.bbox)
                    if len(clipped) > 2:
                        (self.green if green else self.parking).append(
                            [self.area_of.point(lon, lat) for lon, lat in clipped])
                lon, lat = (sum(axis) / len(ring) for axis in zip(*ring))
                if self.area_of.inside(lon, lat):
                    self.props.poi(tags, lon, lat)
                    break
        except osmium.InvalidLocationError:
            return


def props_of(pbf, bbox, origin):
    props = Props(Extract(bbox, origin))
    props.apply_file(str(pbf), locations=True, idx="flex_mem")
    areas = Areas(props)
    areas.apply_file(str(pbf), locations=True, idx="flex_mem",
                     filters=[osmium.filter.KeyFilter(*PLACE_KEYS, *GREEN, "man_made")])
    return {"objects": props.objects, "places": props.places, "green": areas.green, "tram": props.tram,
            "parking": areas.parking, "cycle": props.cycle}


def stops_of(props):
    """Places a tour or charger run can visit. Part of the snapshot, so server and players agree."""
    stops = [list(place) for place in props["places"] if place[0] in {"museum", "landmark"}]
    stops += [["charging", x, z, "EV charger"] for kind, x, z, *_ in props["objects"] if kind == "charging"]
    return stops


def clip(ring, bbox):
    """Sutherland-Hodgman: the river continues far beyond the city rectangle."""
    for axis, limit, sign in ((0, bbox[0], 1), (1, bbox[1], 1), (0, bbox[2], -1), (1, bbox[3], -1)):
        out = []
        for i, p in enumerate(ring):
            q = ring[i - 1]
            keep, kept = (p[axis] - limit) * sign >= 0, (q[axis] - limit) * sign >= 0
            if keep != kept:
                t = (limit - q[axis]) / (p[axis] - q[axis])
                out.append((q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t))
            if keep:
                out.append(p)
        ring = out
    return ring


class Water(osmium.SimpleHandler):
    """Open water: rivers, harbour basins and ponds, clipped to the city rectangle."""

    def __init__(self, area):
        super().__init__()
        self.area_of, self.polygons = area, []

    def ring(self, nodes):
        clipped = clip([(n.lon, n.lat) for n in nodes][:-1], self.area_of.bbox)
        if len(clipped) < 3:
            return None
        points = [self.area_of.point(lon, lat) for lon, lat in clipped]
        return points + points[:1]

    def area(self, area):
        tags = area.tags
        if not (tags.get("natural") == "water" or tags.get("waterway") in {"riverbank", "dock"}):
            return
        if (tags.get("water") in {"fountain", "reflecting_pool"} or tags.get("amenity") == "fountain"
                or tags.get("tunnel", "no") != "no" or tags.get("covered", "no") != "no"):
            return
        try:
            for outer in area.outer_rings():
                ring = self.ring(outer)
                if ring:
                    self.polygons.append({"outer": ring, "holes": [hole for hole in
                                          (self.ring(inner) for inner in area.inner_rings(outer)) if hole]})
        except osmium.InvalidLocationError:
            return


def water_of(pbf, bbox, origin):
    handler = Water(Extract(bbox, origin))
    handler.apply_file(str(pbf), locations=True, idx="flex_mem")
    return handler.polygons


class Highways(osmium.SimpleHandler):
    """Arterials across the region plus every drivable street in and just around the bundled cities."""

    def __init__(self):
        super().__init__()
        self.area_of = Extract(REGION, CITIES["frankfurt"][2])
        self.nodes, self.roads, self.junctions, self.places, self.forests = {}, [], {}, [], []

    def urban(self, lon, lat, margin=.006):
        return any(a - margin <= lon <= c + margin and b - margin <= lat <= d + margin
                   for _, (a, b, c, d), _ in CITIES.values())

    def node(self, node):
        tags = node.tags
        if not len(tags) or not node.location.valid():
            return
        lon, lat = node.location.lon, node.location.lat
        if not self.area_of.inside(lon, lat):
            return
        if tags.get("highway") == "motorway_junction":
            self.junctions[str(node.id)] = [tags.get("ref", "")[:8], tags.get("name", "")[:40]]
        if tags.get("place") in {"city", "town"} and tags.get("name"):
            population = tags.get("population", "0")
            self.places.append([tags["name"][:40], *self.area_of.point(lon, lat),
                                int(population) if population.isdigit() else 0])

    def way(self, way):
        tags = dict(way.tags)
        kind = tags.get("highway")
        if kind not in ARTERIALS and kind not in ROAD_TYPES:
            return
        access = next((tags[k] for k in ("motorcar", "motor_vehicle", "vehicle", "access") if k in tags), "yes")
        # Arterials carry variable speed limits as conditional tags; only access conditions close a road.
        if access not in {"yes", "permissive", "designated"} or any(
                k in tags for k in ("access:conditional", "motor_vehicle:conditional", "motorcar:conditional")):
            return
        run = []
        for node in way.nodes:
            keep = node.location.valid() and self.area_of.inside(node.lon, node.lat)
            if keep and kind not in ARTERIALS:
                # Some towns only reach the trunk roads over secondary ones, so keep those a few kilometres further out.
                keep = self.urban(node.lon, node.lat, .04 if kind.startswith("secondary") else .006)
            if not keep:
                self.flush(way.id, run, tags)
                run = []
                continue
            self.nodes[str(node.ref)] = self.area_of.point(node.lon, node.lat)
            run.append(str(node.ref))
        self.flush(way.id, run, tags)

    def flush(self, ident, refs, tags):
        if len(refs) > 1:
            kept = ROAD_TAGS | {"ref", "destination", "destination:ref", "int_ref"}
            self.roads.append({"id": str(ident), "nodes": list(refs),
                               "tags": {k: v[:160] for k, v in tags.items()
                                        if k in kept and "conditional" not in k}})

    def area(self, area):
        tags = area.tags
        if tags.get("landuse") != "forest" and tags.get("natural") != "wood":
            return
        try:
            for outer in area.outer_rings():
                ring = simplify(clip([(n.lon, n.lat) for n in outer][:-1], REGION), self.area_of, 40)
                if len(ring) > 3 and polygon_area(ring) > 40000:
                    self.forests.append(ring)
        except osmium.InvalidLocationError:
            return


def simplify(ring, area_of, spacing):
    points = []
    for lon, lat in ring:
        point = area_of.point(lon, lat)
        if not points or math.dist(point, points[-1]) >= spacing:
            points.append([round(point[0]), round(point[1])])
    return points


def polygon_area(ring):
    return abs(sum(ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1] for i in range(len(ring)))) / 2


def highways_of(pbf):
    handler = Highways()
    handler.apply_file(str(pbf), locations=True, idx="flex_mem",
                       filters=[osmium.filter.KeyFilter("highway", "place", "landuse", "natural")])
    water = [p for p in water_of(pbf, REGION, CITIES["frankfurt"][2]) if polygon_area(p["outer"]) > 30000]
    used = {node for road in handler.roads for node in road["nodes"]}
    return {"origin": CITIES["frankfurt"][2], "cities": {slug: bbox for slug, (_, bbox, _) in CITIES.items()},
            "nodes": handler.nodes, "roads": handler.roads,
            "junctions": {k: v for k, v in handler.junctions.items() if k in used},
            "places": handler.places, "water": water, "forests": handler.forests}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("pbf", type=pathlib.Path)
    parser.add_argument("--out", type=pathlib.Path, default=pathlib.Path("public/data"))
    parser.add_argument("--source-url", required=True)
    parser.add_argument("--expected-sha256", help="Reject a changed upstream PBF before importing.")
    parser.add_argument("--props-only", action="store_true",
                        help="Only write <city>-props.json; leave the road and building snapshots untouched.")
    parser.add_argument("--water-only", action="store_true",
                        help="Only add water polygons to existing snapshots made from the same PBF.")
    parser.add_argument("--city", action="append", choices=CITIES, help="Only import these cities.")
    parser.add_argument("--highways-only", action="store_true", help="Only write highways.json for the region.")
    args = parser.parse_args()
    digest = hashlib.file_digest(args.pbf.open("rb"), "sha256").hexdigest()
    if args.expected_sha256 and digest != args.expected_sha256:
        raise SystemExit(f"Source SHA-256 mismatch: expected {args.expected_sha256}, got {digest}")
    header = osmium.io.Reader(str(args.pbf)).header()
    timestamp = header.get("osmosis_replication_timestamp") or "unknown"
    args.out.mkdir(parents=True, exist_ok=True)
    if not args.city and not args.props_only and not args.water_only:
        target = args.out / "highways.json"
        payload = {"sha256": digest, "timestamp": timestamp, **highways_of(args.pbf)}
        target.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))
        print(f"{target}: {len(payload['roads'])} roads, {len(payload['junctions'])} exits, "
              f"{len(payload['places'])} places, {len(payload['forests'])} forests; {target.stat().st_size} bytes")
    for slug, (name, bbox, origin) in CITIES.items():
        if args.highways_only:
            break
        if args.city and slug not in args.city:
            continue
        if args.water_only:
            target = args.out / f"{slug}.json"
            payload = json.loads(target.read_text())
            if payload["provenance"]["sha256"] != digest:
                raise SystemExit(f"{target} was made from a different PBF; run a full import.")
            payload["water"] = water_of(args.pbf, bbox, origin)
            target.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))
            print(f"{target}: {len(payload['water'])} water polygons; {target.stat().st_size} bytes")
            continue
        props = props_of(args.pbf, bbox, origin)
        target = args.out / f"{slug}-props.json"
        target.write_text(json.dumps({"version": f"{slug}-v2-{digest[:12]}", **props},
                                     separators=(",", ":"), ensure_ascii=False))
        counts = ", ".join(f"{len(value)} {key}" for key, value in props.items())
        print(f"{target}: {counts}; {target.stat().st_size} bytes")
        if args.props_only:
            continue
        handler = Extract(bbox, origin)
        handler.apply_file(str(args.pbf), locations=True, idx="flex_mem")
        payload = {
            "schema": 1, "city": slug, "name": name,
            "version": f"{slug}-v2-{digest[:12]}", "origin": origin, "bbox": bbox,
            "provenance": {"provider": "Geofabrik GmbH", "source": args.source_url,
                           "sha256": digest, "timestamp": timestamp,
                           "license": "ODbL-1.0", "attribution": "© OpenStreetMap contributors",
                           "importer": "scripts/import_osm.py v2"},
            "nodes": handler.nodes, "roads": handler.roads, "buildings": handler.buildings,
            "barriers": handler.barriers, "pois": stops_of(props),
            "restrictions": [r for r in handler.restrictions if r[1] in handler.nodes],
            "water": water_of(args.pbf, bbox, origin),
        }
        target = args.out / f"{slug}.json"
        target.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))
        print(f"{target}: {len(handler.nodes)} nodes, {len(handler.roads)} roads, "
              f"{len(handler.buildings)} buildings; {target.stat().st_size} bytes")


if __name__ == "__main__":
    main()
