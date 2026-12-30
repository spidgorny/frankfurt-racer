import { parseAreaId } from "./areas";
import { Graph, buildGraph, distance } from "./graph";
import { Point, Snapshot } from "./model";
import { WaterPolygon, waterTest } from "./water";

export type Highways = {
  sha256: string; timestamp: string; origin: Point; cities: Record<string, [number, number, number, number]>;
  nodes: Record<string, Point>; roads: Snapshot["roads"]; junctions: Record<string, [string, string]>;
  places: [string, number, number, number][]; water: WaterPolygon[]; forests: Point[][];
};
export type Rect = { id: string; minX: number; minZ: number; maxX: number; maxZ: number };
export type World = { graph: Graph; region: Highways; rects: Rect[]; open: Set<string>; signs?: RoadSign[] };
/** A world without its functions, so a worker can post it. */
export type PackedWorld = { graph: Omit<Graph, "inWater" | "open">; region: Highways; rects: Rect[]; signs: RoadSign[] };

export const inRect = (p: Point, r: Rect, margin = 0) =>
  p[0] >= r.minX - margin && p[0] <= r.maxX + margin && p[1] >= r.minZ - margin && p[1] <= r.maxZ + margin;
export const rectGap = (p: Point, r: Rect) =>
  Math.hypot(Math.max(r.minX - p[0], 0, p[0] - r.maxX), Math.max(r.minZ - p[1], 0, p[1] - r.maxZ));

const scale = (latitude: number) => 111320 * Math.cos(latitude * Math.PI / 180);
// Snapshots use local metres around their own origin; move them into another origin's metres.
export function reframe(from: Point, to: Point) {
  const ratio = scale(to[1]) / scale(from[1]);
  const dx = (from[0] - to[0]) * scale(to[1]), dz = -(from[1] - to[1]) * 111320;
  return (p: Point): Point => [p[0] * ratio + dx, p[1] + dz];
}

export function reframeSnapshot(data: Snapshot, origin: Point): Snapshot {
  const move = reframe(data.origin, origin), ring = (points: Point[]) => points.map(move);
  const polygon = (p: WaterPolygon) => ({ outer: ring(p.outer), holes: p.holes.map(ring) });
  return {
    ...data, origin,
    nodes: Object.fromEntries(Object.entries(data.nodes).map(([id, p]) => [id, move(p)])),
    buildings: data.buildings.map(b => ({ ...b, polygons: b.polygons.map(polygon) })),
    water: data.water?.map(polygon), barriers: data.barriers?.map(move),
    pois: data.pois?.map(([kind, x, z, name]) => [kind, ...move([x, z]), name])
  };
}

export function reframeHighways(region: Highways, origin: Point): Highways {
  const move = reframe(region.origin, origin), ring = (points: Point[]) => points.map(move);
  return {
    ...region, origin,
    nodes: Object.fromEntries(Object.entries(region.nodes).map(([id, p]) => [id, move(p)])),
    places: region.places.map(([name, x, z, population]) => [name, ...move([x, z]), population]),
    water: region.water.map(p => ({ outer: ring(p.outer), holes: p.holes.map(ring) })),
    forests: region.forests.map(ring)
  };
}

export function cityRects(cities: Highways["cities"], origin: Point): Rect[] {
  return Object.entries(cities).map(([id, [west, south, east, north]]) => ({
    id, minX: (west - origin[0]) * scale(origin[1]), maxX: (east - origin[0]) * scale(origin[1]),
    minZ: -(north - origin[1]) * 111320, maxZ: -(south - origin[1]) * 111320
  }));
}

/** The home city plus the arterial network around it, or null when the city lies outside the region. */
export function buildWorld(home: Snapshot, raw: Highways, collides: (p: Point, y: number) => boolean): World | null {
  const bbox: Snapshot["bbox"] = [8.2, 49.85, 8.97, 50.25];
  let rects = cityRects(raw.cities, home.origin);
  if (parseAreaId(home.city)) {
    const [west, south, east, north] = home.bbox;
    if (east < bbox[0] || west > bbox[2] || north < bbox[1] || south > bbox[3]) return null;
    const [area] = cityRects({ [home.city]: home.bbox }, home.origin);
    // Towns overlapping the area are part of it, or stream in tile by tile.
    rects = [area, ...rects.filter(r => r.minX >= area.maxX || r.maxX <= area.minX || r.minZ >= area.maxZ || r.maxZ <= area.minZ)];
  }
  const own = rects.find(r => r.id === home.city);
  if (!own) return null;
  const region = reframeHighways(raw, home.origin);
  const homeWays = new Set(home.roads.map(road => road.id));
  const roads = [...home.roads];
  for (const road of region.roads) {
    // Autobahns mostly carry a number instead of a name.
    if (!road.tags.name && road.tags.ref) road.tags = { ...road.tags, name: road.tags.ref };
    if (!homeWays.has(road.id)) { roads.push(road); continue; }
    // The snapshot clips its streets at the city edge; add only the segments beyond it.
    let run: string[] = [];
    const flush = () => { if (run.length > 1) roads.push({ ...road, nodes: run }); run = []; };
    for (let i = 1; i < road.nodes.length; i++) {
      const a = road.nodes[i - 1], b = road.nodes[i];
      if (home.nodes[a] && home.nodes[b]) { flush(); continue; }
      if (!run.length) run.push(a);
      run.push(b);
    }
    flush();
  }
  const graph = buildGraph({
    ...home, bbox, roads, nodes: { ...region.nodes, ...home.nodes },
    water: [...home.water ?? [], ...region.water]
  }, (p, y) => inRect(p, own) && collides(p, y));
  return { graph, region, rects, open: openRoads(graph, rects, home.city) };
}

// Cars may only leave the road inside cities whose buildings are loaded.
function openRoads(graph: Graph, rects: Rect[], home: string) {
  const open = new Set([home]);
  graph.open = p => rects.some(r => open.has(r.id) && inRect(p, r));
  return open;
}

export function packWorld(world: World): PackedWorld {
  const graph: Partial<Graph> = { ...world.graph };
  delete graph.inWater; delete graph.open;
  // The raw roads are only needed to build the graph and the signs, and are costly to copy.
  return { graph: graph as PackedWorld["graph"], region: { ...world.region, nodes: {}, roads: [], junctions: {} },
    rects: world.rects, signs: roadSigns(world) };
}

export function unpackWorld({ graph: data, region, rects, signs }: PackedWorld, home: Snapshot): World {
  const graph: Graph = { ...data, inWater: waterTest([...home.water ?? [], ...region.water]) };
  return { graph, region, rects, signs, open: openRoads(graph, rects, home.city) };
}

export type SignLine = { text: string; arrow: "←" | "↖" | "↑" | "↗" | "→"; km?: number };
export type RoadSign = {
  kind: "exit" | "ahead" | "local"; point: Point; y: number; heading: number; width: number;
  title: string; lines: SignLine[];
};

const compass = (from: Point, to: Point) => Math.atan2(to[0] - from[0], to[1] - from[1]);
const turnBetween = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
// Heading is atan2(dx, dz) with z pointing south, so a positive turn is to the driver's left.
const arrowFor = (turn: number): SignLine["arrow"] =>
  turn > 1.05 ? "←" : turn > .3 ? "↖" : turn < -1.05 ? "→" : turn < -.3 ? "↗" : "↑";

/** Towns in a direction: the next one on the way plus the most important one further on. */
export function destinationsToward(places: Highways["places"], from: Point, heading: number, cone = .7, exclude = new Set<string>()) {
  const ahead = places.filter(([name, x, z]) => !exclude.has(name) && distance(from, [x, z]) > 1500 &&
    Math.abs(turnBetween(heading, compass(from, [x, z]))) < cone)
    .map(([name, x, z, population]) => ({ name, population, km: distance(from, [x, z]) / 1000 }))
    .sort((a, b) => a.km - b.km);
  if (!ahead.length) return [];
  const major = [...ahead].sort((a, b) => b.population - a.population)[0];
  const next = ahead.find(place => place !== major && place.km < major.km);
  return (next ? [next, major] : [major]).map(({ name, km }) => ({ text: name, km: Math.max(1, Math.round(km)) }));
}

const mapped = (value?: string) => [...new Set((value ?? "").split(/[;|]/).map(v => v.trim()).filter(Boolean))].slice(0, 2);

/** Autobahn exit signs, advance boards and junction signposts, using mapped destinations where OSM has them. */
export function roadSigns(world: World): RoadSign[] {
  const { graph, region, rects } = world;
  const ways = new Map(region.roads.map(road => [road.id, road.tags]));
  const incoming = new Map<string, number[]>();
  for (const [from, links] of graph.adj) for (const link of links) {
    const list = incoming.get(link.to);
    if (list) list.push(link.edge); else incoming.set(link.to, [link.edge]);
  }
  const headingFrom = (node: string, edgeId: number) => {
    const e = graph.edges[edgeId];
    return compass(graph.nodes.get(node)!, graph.nodes.get(e.a === node ? e.b : e.a)!);
  };
  // Follow a branch for a while to learn which way it ends up going, not just how it peels off.
  const reach = (from: string, edgeId: number, meters = 700) => {
    let previous = from, edge = graph.edges[edgeId], node = edge.a === from ? edge.b : edge.a, travelled = edge.length;
    for (let i = 0; i < 80 && travelled < meters; i++) {
      const heading = compass(graph.nodes.get(previous)!, graph.nodes.get(node)!);
      const options = (graph.adj.get(node) ?? []).filter(link => link.to !== previous)
        .map(link => ({ link, turn: Math.abs(turnBetween(heading, headingFrom(node, link.edge))) }))
        .sort((a, b) => a.turn - b.turn);
      if (!options.length) break;
      previous = node; node = options[0].link.to; edge = graph.edges[options[0].link.edge]; travelled += edge.length;
    }
    return compass(graph.nodes.get(from)!, graph.nodes.get(node)!);
  };
  // Walk back up the carriageway to where an advance sign belongs.
  const upstream = (node: string, meters: number) => {
    let current = node, edgeId: number | undefined, travelled = 0;
    for (let i = 0; i < 60 && travelled < meters; i++) {
      const options: number[] = (incoming.get(current) ?? []).filter(id => {
        const e = graph.edges[id];
        return e.kind === "motorway" || e.kind === "trunk";
      });
      if (!options.length) break;
      edgeId = options[0];
      const e = graph.edges[edgeId];
      current = e.a === current ? e.b : e.a; travelled += e.length;
    }
    return travelled >= meters * .6 && edgeId !== undefined ? { node: current, edge: edgeId } : null;
  };
  const inCity = (p: Point) => rects.some(r => inRect(p, r, 30));
  const signs: RoadSign[] = [];
  const crowded = (point: Point, heading: number, gap: number) => signs.some(s =>
    distance(s.point, point) < gap && Math.abs(turnBetween(s.heading, heading)) < 1);
  const place = (node: string, heading: number, width: number, sign: Pick<RoadSign, "kind" | "title" | "lines">, gap: number) => {
    const point = graph.nodes.get(node)!;
    if (!sign.lines.length || crowded(point, heading, gap)) return;
    signs.push({ ...sign, point, heading, width, y: graph.elevations.get(node) ?? 0 });
  };
  const headingInto = (node: string, edgeId: number) => headingFrom(node, edgeId) + Math.PI;

  for (const [node, [ref, name]] of Object.entries(region.junctions)) {
    const outgoing = graph.adj.get(node) ?? [];
    const off = outgoing.find(link => graph.edges[link.edge].kind.endsWith("_link"));
    const main = outgoing.find(link => !graph.edges[link.edge].kind.endsWith("_link"));
    const into = (incoming.get(node) ?? []).find(id => !graph.edges[id].kind.endsWith("_link"));
    if (!off || into === undefined) continue;
    const heading = headingInto(node, into);
    const direction = reach(node, off.edge);
    const tags = ways.get(graph.edges[off.edge].way) ?? {};
    const exits = mapped(tags.destination);
    const lines: SignLine[] = (exits.length ? exits.map(text => ({ text }))
      : destinationsToward(region.places, graph.nodes.get(node)!, direction, 1))
      .map(line => ({ ...line, arrow: "↗" }));
    const title = `Ausfahrt ${ref}${name ? ` ${name}` : ""}`.trim();
    const width = graph.edges[into].width;
    place(node, heading, width, { kind: "exit", title, lines }, 120);
    const before = upstream(node, 450);
    if (before && main) {
      const straight = mapped((ways.get(graph.edges[main.edge].way) ?? {}).destination);
      const through = straight.length ? straight.map(text => ({ text }))
        : destinationsToward(region.places, graph.nodes.get(node)!, reach(node, main.edge, 3000), .6,
          new Set(lines.map(line => line.text)));
      place(before.node, headingInto(before.node, before.edge), graph.edges[before.edge].width, {
        kind: "ahead", title: `${title} · 450 m`,
        lines: [...through.map(line => ({ ...line, arrow: "↑" as const })), ...lines]
      }, 250);
    }
  }

  const signposted = new Set(["primary", "secondary", "trunk", "primary_link"]);
  for (const [node, links] of graph.adj) {
    const point = graph.nodes.get(node)!;
    if (inCity(point) || !graph.component.has(node)) continue;
    for (const id of incoming.get(node) ?? []) {
      const e = graph.edges[id];
      if (!signposted.has(e.kind)) continue;
      const from = e.a === node ? e.b : e.a, heading = headingInto(node, id);
      const choices = links.filter(link => link.to !== from);
      if (choices.length < 2) continue;
      const lines: SignLine[] = [], used = new Set<string>();
      for (const link of choices) {
        const turn = turnBetween(heading, headingFrom(node, link.edge));
        const [towards] = destinationsToward(region.places, point, reach(node, link.edge), .8, used).slice(-1);
        if (towards) { used.add(towards.text); lines.push({ ...towards, arrow: arrowFor(turn) }); }
      }
      if (lines.length > 1) place(node, heading, e.width, { kind: "local", title: "", lines: lines.slice(0, 3) }, 500);
    }
  }
  // Leaving a city, confirm what lies ahead.
  for (const e of graph.edges) {
    if (!e.enabled || !["primary", "secondary"].includes(e.kind)) continue;
    for (const [a, b, allowed] of [[e.a, e.b, e.forward], [e.b, e.a, e.backward]] as const) {
      const p = graph.nodes.get(a)!, q = graph.nodes.get(b)!;
      if (!allowed || !rects.some(r => inRect(p, r) && !inRect(q, r))) continue;
      const heading = compass(p, q);
      const lines = destinationsToward(region.places, q, reach(a, e.id, 1500), .9)
        .map(line => ({ ...line, arrow: "↑" as const }));
      place(b, heading, e.width, { kind: "local", title: "", lines }, 200);
    }
  }
  return signs;
}
