import { Challenge, Mode, Point, RULES, Snapshot } from "./model";
import { waterTest } from "./water";

export type Edge = {
  id: number; a: string; b: string; p: Point; q: Point;
  y: number; y2: number; length: number; width: number; name: string;
  layer: number; bridge: boolean; tunnel: boolean; overWater: boolean; forward: boolean; backward: boolean;
  enabled: boolean; way: string; surface: string; kind: string; bikeLeft?: boolean; bikeRight?: boolean;
};
export type Restriction = { from: string; to: string; only: boolean };
export const roadWidth = (tags: Record<string, string>) => {
  // Autobahn lanes are wider and keep a hard shoulder.
  if (tags.highway === "motorway" || tags.highway === "trunk")
    return Math.min(19, (Number(tags.lanes) || 2) * 3.75 + 3);
  return Math.max(6, Math.min(16, parseFloat(tags.width) || (Number(tags.lanes) || 2) * 3.2));
};
const hasLane = (tags: Record<string, string>, side: "left" | "right") =>
  [tags.cycleway, tags["cycleway:both"], tags[`cycleway:${side}`]].some(v => v === "lane" || v === "opposite_lane");
export const DECK_HEIGHT = 5, MAX_GRADE = .06;
export type Graph = {
  nodes: Map<string, Point>; edges: Edge[]; adj: Map<string, { to: string; edge: number; cost: number }[]>;
  component: Set<string>; cells: Map<string, Edge[]>; elevations: Map<string, number>;
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  inWater: (p: Point) => boolean; restrictions: Map<string, Restriction[]>;
  // When set, cars may leave the road only where this holds; elsewhere the road edges are walls.
  open?: (p: Point) => boolean;
};
export const forbidsTurn = (rules: Restriction[] | undefined, from: string, to: string) => !!rules?.some(r =>
  r.from === from && (r.only ? to !== r.to && to !== from : to === r.to && to !== from));
export const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const cellKey = (x: number, z: number) => `${Math.floor(x / 64)},${Math.floor(z / 64)}`;
export class CoverageError extends Error {}

// Time-dependent access closes a road; speed limit or parking conditions do not.
export const conditionalAccess = (t: Record<string, string>) =>
  ["access", "vehicle", "motor_vehicle", "motorcar"].some(key => `${key}:conditional` in t);

/** Edges for the drivable roads, numbered from zero and not yet graded. */
export function roadEdges(nodes: Map<string, Point>, roads: Snapshot["roads"]) {
  const edges: Edge[] = [];
  for (const road of roads) {
    const t = road.tags;
    const access = t.motorcar ?? t.motor_vehicle ?? t.vehicle ?? t.access ?? "yes";
    if (!["yes", "permissive", "designated"].includes(access) || conditionalAccess(t)) continue;
    // A building passage is an ordinary street under an arch, not an underpass.
    const bridge = !!t.bridge && t.bridge !== "no", tunnel = !!t.tunnel && !["no", "building_passage"].includes(t.tunnel);
    const mappedLayer = Number(t.layer);
    const layer = Math.max(-3, Math.min(3, t.layer !== undefined && Number.isFinite(mappedLayer) ? mappedLayer : bridge ? 1 : tunnel ? -1 : 0));
    for (let i = 1; i < road.nodes.length; i++) {
      const a = road.nodes[i - 1], b = road.nodes[i], p = nodes.get(a), q = nodes.get(b);
      if (!p || !q) throw new Error(`Missing OSM node in road ${road.id}`);
      const length = distance(p, q);
      if (length < 0.1) continue;
      const forward = t.oneway !== "-1";
      const backward = !["yes", "1", "true", "-1"].includes(t.oneway ?? (t.junction === "roundabout" ? "yes" : ""));
      const edge: Edge = {
        id: edges.length, a, b, p, q, length, width: roadWidth(t), layer, y: 0, y2: 0,
        way: road.id, surface: t.surface ?? "", kind: t.highway ?? "",
        bikeLeft: hasLane(t, "left"), bikeRight: hasLane(t, "right"),
        bridge, tunnel, overWater: false,
        name: t.name || "Unnamed street", forward, backward: backward || t.oneway === "-1", enabled: true
      };
      edges.push(edge);
    }
  }
  return edges;
}

export function linkEdge(adj: Graph["adj"], edge: Edge) {
  for (const id of [edge.a, edge.b]) if (!adj.has(id)) adj.set(id, []);
  if (edge.forward) adj.get(edge.a)!.push({ to: edge.b, edge: edge.id, cost: edge.length });
  if (edge.backward) adj.get(edge.b)!.push({ to: edge.a, edge: edge.id, cost: edge.length });
}

export function indexEdge(cells: Graph["cells"], edge: Edge) {
  for (let x = Math.floor(Math.min(edge.p[0], edge.q[0]) / 64) - 1; x <= Math.floor(Math.max(edge.p[0], edge.q[0]) / 64) + 1; x++)
    for (let z = Math.floor(Math.min(edge.p[1], edge.q[1]) / 64) - 1; z <= Math.floor(Math.max(edge.p[1], edge.q[1]) / 64) + 1; z++) {
      const key = `${x},${z}`, list = cells.get(key) ?? [];
      list.push(edge); cells.set(key, list);
    }
}

/** Whether a building or barrier stands on the road. */
export function blocked(e: Edge, collides: (p: Point, y: number) => boolean) {
  const samples = Math.ceil(e.length);
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    if (collides([e.p[0] + (e.q[0] - e.p[0]) * t, e.p[1] + (e.q[1] - e.p[1]) * t], e.y + (e.y2 - e.y) * t)) return true;
  }
  return false;
}

export function buildGraph(data: Snapshot, collides?: (p: Point, y: number) => boolean, anchor?: string): Graph {
  const nodes = new Map(Object.entries(data.nodes));
  const adj: Graph["adj"] = new Map([...nodes.keys()].map(id => [id, []]));
  const inWater = waterTest(data.water ?? []);
  const edges = roadEdges(nodes, data.roads);
  edges.forEach(e => linkEdge(adj, e));
  markWaterBridges(edges, inWater);
  const elevations = gradedElevations(nodes, edges);
  edges.forEach(e => { e.y = elevations.get(e.a) ?? 0; e.y2 = elevations.get(e.b) ?? 0; });
  if (collides) {
    for (const e of edges) if (blocked(e, collides)) e.enabled = false;
    for (const [id, links] of adj) adj.set(id, links.filter(link => edges[link.edge].enabled));
  }
  // One-way rules only cost time, so every physically connected street is playable,
  // including those whose legal way back leaves the map.
  const component = largestArea(adj, edges, anchor);
  if (component.size < 3) throw new CoverageError("No connected drivable area in this snapshot.");
  const cells: Graph["cells"] = new Map();
  for (const edge of edges) {
    if (!edge.enabled || !component.has(edge.a) || !component.has(edge.b)) continue;
    indexEdge(cells, edge);
  }
  const longitudeScale = 111320 * Math.cos(data.origin[1] * Math.PI / 180);
  const bounds = {
    minX: (data.bbox[0] - data.origin[0]) * longitudeScale,
    maxX: (data.bbox[2] - data.origin[0]) * longitudeScale,
    minZ: -(data.bbox[3] - data.origin[1]) * 111320,
    maxZ: -(data.bbox[1] - data.origin[1]) * 111320
  };
  const restrictions: Graph["restrictions"] = new Map();
  for (const [from, via, to, kind] of data.restrictions ?? []) {
    const list = restrictions.get(via) ?? [];
    list.push({ from, to, only: kind === "only" }); restrictions.set(via, list);
  }
  return { nodes, adj, edges, component, cells, elevations, bounds, inWater, restrictions };
}

// River banks sit far above the water, so a bridge across it stays at street level.
export function markWaterBridges(edges: Edge[], inWater: (p: Point) => boolean) {
  const atNode = new Map<string, Edge[]>();
  for (const e of edges) if (e.bridge) for (const id of [e.a, e.b]) {
    const list = atNode.get(id);
    if (list) list.push(e); else atNode.set(id, [e]);
  }
  const seen = new Set<Edge>();
  for (const first of edges) {
    if (!first.bridge || seen.has(first)) continue;
    const deck = [first]; seen.add(first);
    for (let i = 0; i < deck.length; i++) for (const id of [deck[i].a, deck[i].b])
      for (const next of atNode.get(id)!) if (!seen.has(next)) { seen.add(next); deck.push(next); }
    const crosses = deck.some(e => {
      for (let i = 0, steps = Math.ceil(e.length / 8); i <= steps; i++)
        if (inWater([e.p[0] + (e.q[0] - e.p[0]) * i / steps, e.p[1] + (e.q[1] - e.p[1]) * i / steps])) return true;
      return false;
    });
    if (crosses) deck.forEach(e => { e.overWater = true; });
  }
}

// Decks and underpasses take their mapped layer; connected roads ramp to them no steeper than MAX_GRADE.
export function gradedElevations(nodes: Map<string, Point>, edges: Edge[]) {
  const links = new Map<string, [string, number][]>();
  for (const e of edges) {
    for (const [a, b] of [[e.a, e.b], [e.b, e.a]]) {
      const list = links.get(a);
      if (list) list.push([b, e.length]); else links.set(a, [[b, e.length]]);
    }
  }
  const elevations = new Map([...nodes.keys()].map(id => [id, 0]));
  for (const sign of [1, -1]) {
    const height = new Map<string, number>();
    for (const e of edges) {
      const target = (e.bridge && !e.overWater) || e.tunnel ? e.layer * DECK_HEIGHT * sign : 0;
      if (target > 0) for (const id of [e.a, e.b]) height.set(id, Math.max(target, height.get(id) ?? 0));
    }
    const queue = [...height.keys()];
    for (let i = 0; i < queue.length; i++) for (const [next, length] of links.get(queue[i]) ?? []) {
      const value = height.get(queue[i])! - length * MAX_GRADE;
      if (value > (height.get(next) ?? 0) + .001) { height.set(next, value); queue.push(next); }
    }
    for (const [id, value] of height) elevations.set(id, elevations.get(id)! + value * sign);
  }
  return elevations;
}

function largestArea(adj: Graph["adj"], edges: Edge[], anchor?: string) {
  const links = new Map<string, string[]>();
  for (const e of edges) {
    if (!e.enabled) continue;
    for (const [a, b] of [[e.a, e.b], [e.b, e.a]]) {
      const list = links.get(a);
      if (list) list.push(b); else links.set(a, [b]);
    }
  }
  const visited = new Set<string>();
  let largest = new Set<string>();
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    const area = new Set([start]); visited.add(start);
    for (const id of area) for (const next of links.get(id) ?? [])
      if (!visited.has(next)) { visited.add(next); area.add(next); }
    if (anchor && area.has(anchor)) return area;
    if (area.size > largest.size) largest = area;
  }
  return anchor ? new Set<string>() : largest;
}

// A binary heap: areas have tens of thousands of junctions.
function pushQueued<T>(heap: [number, T][], item: [number, T]) {
  let i = heap.push(item) - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent][0] <= item[0]) break;
    heap[i] = heap[parent]; i = parent;
  }
  heap[i] = item;
}
function popNearest<T>(heap: [number, T][]) {
  const top = heap[0], last = heap.pop()!;
  if (heap.length) {
    let i = 0;
    for (;;) {
      let child = i * 2 + 1;
      if (child >= heap.length) break;
      if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0]) child++;
      if (heap[child][0] >= last[0]) break;
      heap[i] = heap[child]; i = child;
    }
    heap[i] = last;
  }
  return top;
}

export function shortestPath(graph: Graph, start: string, end: string, omit = -1) {
  // At restricted junctions the arriving way is part of the search state.
  type State = { key: string; id: string; way: string };
  const first = { key: start, id: start, way: "" };
  const costs = new Map<string, number>([[start, 0]]), previous = new Map<string, { from: State; edge: number }>();
  const queue: [number, State][] = [[0, first]];
  let goal: State | undefined;
  while (queue.length) {
    const [cost, state] = popNearest(queue);
    if (cost !== costs.get(state.key)) continue;
    if (state.id === end) { goal = state; break; }
    for (const link of graph.adj.get(state.id) ?? []) {
      if (link.edge === omit || !graph.component.has(link.to)) continue;
      const way = graph.edges[link.edge].way;
      if (state.way && forbidsTurn(graph.restrictions.get(state.id), state.way, way)) continue;
      const restricted = graph.restrictions.has(link.to);
      const next = { key: restricted ? `${link.to}|${way}` : link.to, id: link.to, way: restricted ? way : "" };
      const value = cost + link.cost;
      if (value < (costs.get(next.key) ?? Infinity)) {
        costs.set(next.key, value); previous.set(next.key, { from: state, edge: link.edge }); pushQueued(queue, [value, next]);
      }
    }
  }
  const path: number[] = [];
  for (let cursor = goal; cursor && cursor.key !== start;) {
    const step = previous.get(cursor.key)!; path.unshift(step.edge); cursor = step.from;
  }
  return { distance: goal ? costs.get(goal.key)! : Infinity, path };
}

// Museums, landmarks or chargers that sit beside a drivable street, as graph nodes.
function stops(data: Snapshot, graph: Graph, mode: Mode) {
  const found: NonNullable<Challenge["checkpoints"]> = [], used = new Set<string>();
  for (const [kind, x, z, name] of data.pois ?? []) {
    if ((mode === "chargers") !== (kind === "charging")) continue;
    let node = "", street = "", nearest = 70;
    for (const edge of graph.cells.get(cellKey(x, z)) ?? []) {
      if (edge.bridge || edge.tunnel) continue;
      for (const id of [edge.a, edge.b]) {
        const gap = distance(graph.nodes.get(id)!, [x, z]);
        if (gap < nearest) { nearest = gap; node = id; street = edge.name; }
      }
    }
    // Most chargers are unnamed in OSM, so tell them apart by street.
    const label = kind === "charging" && street !== "Unnamed street" ? `${name}, ${street}` : name;
    if (node && !used.has(node)) { used.add(node); found.push({ node, name: label, kind }); }
  }
  return found.sort((a, b) => a.node.localeCompare(b.node));
}

const sequence = (seed: number) => {
  let random = seed >>> 0;
  return () => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random / 4294967296; };
};

function generateRun(data: Snapshot, graph: Graph, seed: number, mode: Mode): Challenge {
  const all = stops(data, graph, mode);
  const next = sequence(seed);
  for (let attempt = 0; attempt < 40 && all.length > 3; attempt++) {
    const chosen = [all[Math.floor(next() * all.length)]];
    let shortest = 0, minimum = 0;
    // Start at one stop, then visit three more, each a short drive apart.
    for (let i = 0; i < 60 && chosen.length < 4; i++) {
      const from = chosen[chosen.length - 1], to = all[Math.floor(next() * all.length)];
      const gap = (a: string) => distance(graph.nodes.get(a)!, graph.nodes.get(to.node)!);
      if (chosen.some(stop => gap(stop.node) < 200 || stop.name === to.name && mode === "tour") || gap(from.node) > 900) continue;
      const route = shortestPath(graph, from.node, to.node);
      if (route.distance > 2000) continue;
      chosen.push(to); shortest += route.distance; minimum += gap(from.node);
    }
    if (chosen.length === 4) {
      const [start, ...checkpoints] = chosen;
      return { id: `${data.version}.${seed}.${RULES}.${mode}`, seed, snapshot: data.version, rules: RULES, mode, checkpoints,
        start: start.node, end: checkpoints[2].node, shortest, alternate: shortest,
        // Each checkpoint counts from 15 m away.
        minimumDistance: Math.max(0, minimum - 45) };
    }
  }
  throw new CoverageError(mode === "tour" ? "Not enough sights near roads here for a tour." : "Not enough chargers near roads here.");
}

export function generateChallenge(data: Snapshot, graph: Graph, seed: number, mode?: Mode): Challenge {
  if (mode) return generateRun(data, graph, seed, mode);
  const neighbors = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (!edge.enabled) continue;
    for (const [a, b] of [[edge.a, edge.b], [edge.b, edge.a]]) {
      const set = neighbors.get(a) ?? new Set<string>();
      set.add(b); neighbors.set(a, set);
    }
  }
  const junctions = [...graph.component].filter(id => {
    return (neighbors.get(id)?.size ?? 0) >= 3;
  }).sort();
  if (junctions.length < 2) throw new CoverageError("This area has no usable alternate-route junctions.");
  const next = sequence(seed);
  for (let i = 0; i < 160; i++) {
    const start = junctions[Math.floor(next() * junctions.length)], end = junctions[Math.floor(next() * junctions.length)];
    if (start === end || distance(graph.nodes.get(start)!, graph.nodes.get(end)!) < 450) continue;
    const route = shortestPath(graph, start, end);
    if (route.distance < 600 || route.distance > 2600 || route.path.length < 5) continue;
    const alternate = shortestPath(graph, start, end, route.path[Math.floor(route.path.length / 2)]);
    if (alternate.distance < route.distance * 2.7 && alternate.distance < 4500) {
      return { id: `${data.version}.${seed}.${RULES}`, seed, snapshot: data.version, rules: RULES,
        start, end, shortest: route.distance, alternate: alternate.distance,
        minimumDistance: distance(graph.nodes.get(start)!, graph.nodes.get(end)!) };
    }
  }
  throw new CoverageError("Could not generate a connected challenge with alternate routes. Try another seed.");
}

export const MIN_PICKED_GAP = 100;
/** A sprint between two junctions the driver chose on the map. */
export function customChallenge(data: Snapshot, graph: Graph, start: string, end: string): Challenge {
  if (!graph.component.has(start) || !graph.component.has(end))
    throw new CoverageError("Those points are not on drivable streets in this snapshot.");
  const gap = distance(graph.nodes.get(start)!, graph.nodes.get(end)!);
  if (gap < MIN_PICKED_GAP) throw new CoverageError(`Pick a destination at least ${MIN_PICKED_GAP} m from the start.`);
  const route = shortestPath(graph, start, end);
  // One-way streets leaving the map can leave no legal route; the picked pair is still drivable.
  const shortest = Number.isFinite(route.distance) ? route.distance : gap;
  return { id: `${data.version}.0.${RULES}.at-${start}-${end}`, seed: 0, snapshot: data.version, rules: RULES,
    start, end, shortest, alternate: shortest, minimumDistance: gap, custom: true };
}

/** The drivable street node nearest to a map point; tunnels can't be picked from above. */
export function nearestNode(graph: Graph, point: Point, reach: number) {
  let found: string | null = null, nearest = reach;
  for (const edge of graph.edges) {
    if (!edge.enabled || edge.tunnel) continue;
    for (const id of [edge.a, edge.b]) {
      const gap = distance(graph.nodes.get(id)!, point);
      if (gap < nearest && graph.component.has(id)) { nearest = gap; found = id; }
    }
  }
  return found;
}

export function project(p: Point, e: Edge) {
  const t = Math.max(0, Math.min(1, ((p[0] - e.p[0]) * (e.q[0] - e.p[0]) + (p[1] - e.p[1]) * (e.q[1] - e.p[1])) / e.length ** 2));
  const point: Point = [e.p[0] + (e.q[0] - e.p[0]) * t, e.p[1] + (e.q[1] - e.p[1]) * t];
  return { point, t, distance: distance(p, point), y: e.y + (e.y2 - e.y) * t };
}
