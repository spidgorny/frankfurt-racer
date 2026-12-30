// The live counterpart of scripts/import_tiles.py: everything in a map tile besides streets and buildings.
import type { MapTile } from "../areas";
import { Point } from "../model";

type Tags = Record<string, string>;
export type Element =
  | { type: "node"; id: number; lat: number; lon: number; tags?: Tags }
  | { type: "way"; id: number; nodes: number[]; tags?: Tags }
  | { type: "relation"; id: number; tags?: Tags; members: { type: string; ref: number; role: string }[] };
export type Feature = { properties: { tags?: Tags; tainted?: boolean } | null; geometry: { type: string; coordinates: unknown } };
export type Details = Required<Pick<MapTile, "barriers" | "restrictions" | "water" | "green" | "parking" | "tram" |
  "cycle" | "objects" | "places" | "districts">>;

const GREEN: Record<string, string> = {
  leisure: "park|garden|playground", landuse: "grass|village_green|recreation_ground|cemetery|forest", natural: "wood"
};
const BARRIERS = "bollard|block|jersey_barrier", FURNITURE = "traffic_signals|crossing|stop|give_way|bus_stop|street_lamp";
const PLACES = "suburb|quarter|town|village";
const BUSINESS = new Set(["restaurant", "cafe", "bar", "pub", "fast_food", "bank", "pharmacy", "cinema", "theatre",
  "nightclub", "library"]);

/** Overpass statements for `detailsOf`. */
export const detailQuery = (bbox: string) => [
  `node["barrier"~"^(${BARRIERS})$"]`, `way["barrier"~"^(${BARRIERS})$"]`, `relation["type"="restriction"]`,
  `way["natural"="water"]`, `relation["natural"="water"]`,
  `way["waterway"~"^(riverbank|dock)$"]`, `relation["waterway"~"^(riverbank|dock)$"]`,
  ...Object.entries(GREEN).flatMap(([k, v]) => [`way["${k}"~"^(${v})$"]`, `relation["${k}"~"^(${v})$"]`]),
  `way["amenity"="parking"]`, `way["railway"="tram"]`, `way["highway"="cycleway"]`,
  `node["highway"~"^(${FURNITURE})$"]`, `node["natural"="tree"]`, `node["emergency"="fire_hydrant"]`, `node["traffic_sign"]`,
  `node["amenity"]`, `node["tourism"]`, `node["historic"]`, `node["man_made"="tower"]`,
  `node["shop"]["name"]`, `node["office"]["name"]`, `node["craft"]["name"]`,
  `way["amenity"]["name"]`, `way["tourism"]["name"]`, `way["historic"]["name"]`, `way["man_made"="tower"]`,
  `node["place"~"^(${PLACES})$"]`
].map(statement => `${statement}(${bbox});`).join("");

function placeKind(t: Tags): [kind: string, name?: string] | null {
  const name = (t.name || t.brand || "").trim().slice(0, 40), { amenity, tourism, historic } = t;
  if (tourism === "museum" && name) return ["museum", name];
  if (amenity === "charging_station") return ["charging"];
  if (amenity === "fuel") return ["fuel"];
  // Stolpersteine are tiny pavement plaques, not monuments.
  if ((historic === "memorial" || historic === "monument") && t.memorial !== "stolperstein") return ["memorial"];
  if (tourism === "artwork") return ["artwork"];
  if (name && (tourism === "attraction" || ["castle", "church", "city_gate", "tower", "building"].includes(historic)
      || t.man_made === "tower" || amenity === "townhall" || amenity === "theatre"
      || (amenity === "place_of_worship" && "wikipedia" in t))) return ["landmark", name];
  if (amenity === "fountain") return ["fountain"];
  if (name && ("shop" in t || "office" in t || "craft" in t || BUSINESS.has(amenity) || tourism === "hotel" || tourism === "hostel"))
    return ["business", name];
  return null;
}

function objectKind(t: Tags) {
  const highway = ({ traffic_signals: "signal", crossing: "crossing", stop: "stop", give_way: "give_way",
    bus_stop: "bus_stop", street_lamp: "lamp" } as Record<string, string>)[t.highway];
  if (highway) return highway === "crossing" && t.crossing === "unmarked" ? null : highway;
  if (t.natural === "tree") return "tree";
  if (t.amenity === "bench" || t.amenity === "waste_basket" || t.amenity === "post_box") return t.amenity;
  if (t.emergency === "fire_hydrant") return "hydrant";
  return "traffic_sign" in t ? "sign" : null;
}

function solidBarrier(t: Tags) {
  if (!new RegExp(`^(${BARRIERS})$`).test(t.barrier ?? "") || ["removable", "rising", "flexible"].includes(t.bollard)) return false;
  return !["yes", "permissive", "designated"].includes(t.motorcar ?? t.motor_vehicle ?? t.vehicle);
}

/** Sutherland-Hodgman against [west, south, east, north]; returns an open ring. */
function clip(ring: Point[], [west, south, east, north]: number[]) {
  for (const [axis, limit, sign] of [[0, west, 1], [1, south, 1], [0, east, -1], [1, north, -1]]) {
    const out: Point[] = [];
    ring.forEach((p, i) => {
      const q = ring[(i || ring.length) - 1];
      const keep = (p[axis] - limit) * sign >= 0, kept = (q[axis] - limit) * sign >= 0;
      if (keep !== kept) {
        const t = (limit - q[axis]) / (p[axis] - q[axis]);
        out.push([q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t]);
      }
      if (keep) out.push(p);
    });
    ring = out;
  }
  return ring;
}

export function detailsOf(elements: Element[], features: Feature[], bounds: [number, number, number, number]): Details {
  const [west, south, east, north] = bounds;
  const owns = ([lon, lat]: Point) => lon >= west && lon < east && lat >= south && lat < north;
  const round = (p: Point): Point => [Math.round(p[0] * 1e7) / 1e7, Math.round(p[1] * 1e7) / 1e7];
  const scale = 111320 * Math.cos(south * Math.PI / 180);
  const gap = (a: Point, b: Point) => Math.hypot((a[0] - b[0]) * scale, (a[1] - b[1]) * 111320);
  const found: Details = { barriers: [], restrictions: [], water: [], green: [], parking: [], tram: [], cycle: [],
    objects: [], places: [], districts: [] };

  // The same place is often mapped both as a node and as a building.
  const place = (t: Tags, p: Point) => {
    const kind = placeKind(t);
    if (!kind || !owns(p)) return;
    const [type, name] = kind;
    if (name === undefined) {
      if (found.objects.every(o => o[0] !== type || gap([o[1], o[2]], p) > 3)) found.objects.push([type, ...round(p)]);
    } else if (found.places.every(o => o[3] !== name || gap([o[1], o[2]], p) > 30))
      found.places.push([type as "business" | "museum" | "landmark", ...round(p), name]);
  };
  // Runs of consecutive segments whose midpoints lie in this tile.
  const lines = (points: (Point | undefined)[], target: Point[][]) => {
    let run: Point[] = [];
    const flush = () => { if (run.length > 1) target.push(run); run = []; };
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (!a || !b || !owns([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])) { flush(); continue; }
      if (!run.length) run.push(round(a));
      run.push(round(b));
    }
    flush();
  };

  const nodes = new Map<number, Point>();
  for (const e of elements) {
    if (e.type !== "node") continue;
    const p: Point = [e.lon, e.lat];
    nodes.set(e.id, p);
    const t = e.tags;
    if (!t) continue;
    place(t, p);
    if (!owns(p)) continue;
    const kind = objectKind(t);
    if (kind) found.objects.push([kind, ...round(p)]);
    if (solidBarrier(t)) found.barriers.push(round(p));
    if (new RegExp(`^(${PLACES})$`).test(t.place ?? "") && t.name) found.districts.push([t.name.slice(0, 40), ...round(p)]);
  }

  const signs: [Point, number][] = [];
  for (const e of elements) {
    if (e.type === "relation") {
      const t = e.tags ?? {}, kind = t["restriction:motorcar"] ?? t.restriction ?? "";
      const via = e.members.filter(m => m.role === "via");
      if (t.type !== "restriction" || t.except?.includes("motorcar") || !/^(no|only)_/.test(kind) || kind === "no_u_turn"
          || via.length !== 1 || via[0].type !== "node" || !nodes.has(via[0].ref) || !owns(nodes.get(via[0].ref)!)) continue;
      for (const from of e.members.filter(m => m.role === "from")) for (const to of e.members.filter(m => m.role === "to"))
        found.restrictions.push([String(from.ref), String(via[0].ref), String(to.ref), kind.startsWith("only_") ? "only" : "no"]);
    }
    if (e.type !== "way" || !e.tags) continue;
    const t = e.tags, points = e.nodes.map(id => nodes.get(id));
    if (t.railway === "tram" && (t.tunnel ?? "no") === "no") lines(points, found.tram);
    if (t.highway === "cycleway" && (t.tunnel ?? "no") === "no" && !t.bridge) lines(points, found.cycle);
    if (solidBarrier(t)) for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (!a || !b) continue;
      const steps = Math.max(1, Math.ceil(gap(a, b) / 1.6));
      for (let s = 0; s <= steps; s++) {
        const p: Point = [a[0] + (b[0] - a[0]) * s / steps, a[1] + (b[1] - a[1]) * s / steps];
        if (owns(p)) found.barriers.push(round(p));
      }
    }
    if (t.highway && /^\d+$/.test(t.maxspeed ?? "")) {
      const i = Math.floor(points.length / 2), a = points[i - 1], b = points[i], speed = Number(t.maxspeed);
      if (!a || !b) continue;
      const p: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      // Split ways repeat the same limit; keep one sign per 150 m.
      if (owns(p) && signs.every(([q, value]) => value !== speed || gap(p, q) > 150)) {
        signs.push([p, speed]); found.objects.push(["speed", ...round(p), speed]);
      }
    }
  }

  for (const feature of features) {
    const t = feature.properties?.tags ?? {}, geometry = feature.geometry;
    if (feature.properties?.tainted || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) continue;
    const polygons = (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates) as Point[][][];
    const first = polygons[0]?.[0]?.slice(0, -1);
    if (!first?.length) continue;
    place(t, [first.reduce((s, p) => s + p[0], 0) / first.length, first.reduce((s, p) => s + p[1], 0) / first.length]);
    const green = Object.entries(GREEN).some(([k, v]) => new RegExp(`^(${v})$`).test(t[k] ?? ""));
    // Underground and multi-storey car parks aren't open surfaces to drive on.
    const parking = t.amenity === "parking" && !t.building && ["surface", "lane", "street_side"].includes(t.parking ?? "surface");
    const water = (t.natural === "water" || t.waterway === "riverbank" || t.waterway === "dock")
      && t.water !== "fountain" && t.water !== "reflecting_pool" && t.amenity !== "fountain"
      && (t.tunnel ?? "no") === "no" && (t.covered ?? "no") === "no";
    if (!green && !parking && !water) continue;
    for (const [outer, ...holes] of polygons) {
      const part = (ring: Point[]) => clip(ring.slice(0, -1), bounds).map(round);
      const shape = part(outer);
      if (shape.length < 3) continue;
      if (green) found.green.push(shape);
      else if (parking) found.parking.push(shape);
      else found.water.push({ outer: [...shape, shape[0]],
        holes: holes.map(part).filter(h => h.length > 2).map(h => [...h, h[0]]) });
    }
  }
  return found;
}
