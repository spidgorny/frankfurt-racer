import { Car } from "./driving";
import { Edge, Graph, distance, project } from "./graph";
import { Point } from "./model";
import { Box, Tram, TramRoute, tramsAt } from "./trams";

const CELL = 160, RANGE = 320, TRAM_RANGE = 450;
const RADIUS = 1.1;
export const CAR_LENGTH = 4.2, CAR_WIDTH = 1.8;
const STREETS = new Set(["residential", "living_street", "tertiary", "unclassified", "secondary"]);

export type Vehicle = Box & { colour: number };
type Loop = { points: Point[]; heights: number[]; along: number[]; speed: number; cars: { at: number; colour: number }[] };
type Cell = { loops: Loop[]; parked: Vehicle[] };
export type Life = { trams: Tram[]; moving: Vehicle[]; parked: Vehicle[] };

// A seeded generator, so each patch of the city gets the same traffic for everyone.
function random(x: number, z: number) {
  let seed = (Math.imul(x, 73856093) ^ Math.imul(z, 19349663) ^ 0x5f3759df) >>> 0;
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const drivable = (graph: Graph, e: Edge) => e.enabled && !e.tunnel && e.width >= 6.4 && e.kind !== "living_street" &&
  graph.component.has(e.a) && graph.component.has(e.b);

/** The shortest legal way back to `start`, looking no further than a few streets. */
function wayBack(graph: Graph, from: string, start: string) {
  const origin = graph.nodes.get(start)!;
  const cost = new Map([[from, 0]]), previous = new Map<string, string>(), open = new Set([from]);
  for (let steps = 0; open.size && steps < 600; steps++) {
    let id = "", best = Infinity;
    for (const candidate of open) if (cost.get(candidate)! < best) { best = cost.get(candidate)!; id = candidate; }
    open.delete(id);
    if (id === start) {
      const path = [id];
      while (path[0] !== from) path.unshift(previous.get(path[0])!);
      return path;
    }
    for (const link of graph.adj.get(id) ?? []) {
      if (!drivable(graph, graph.edges[link.edge]) || distance(graph.nodes.get(link.to)!, origin) > 500) continue;
      const total = best + link.cost;
      if (total < (cost.get(link.to) ?? Infinity)) { cost.set(link.to, total); previous.set(link.to, id); open.add(link.to); }
    }
  }
  return null;
}

/** A round trip along the streets: wander out, then take the shortest way home. */
function findLoop(graph: Graph, edge: Edge, next: () => number): string[] | null {
  const start = edge.forward ? edge.a : edge.b;
  const route = [start, edge.forward ? edge.b : edge.a];
  let length = edge.length;
  while (length < 320 && route.length < 60) {
    const here = route[route.length - 1], last = route[route.length - 2];
    const links = (graph.adj.get(here) ?? []).filter(link => link.to !== last && !route.includes(link.to) &&
      drivable(graph, graph.edges[link.edge]));
    if (!links.length) break;
    const link = links[Math.floor(next() * links.length)];
    route.push(link.to); length += link.cost;
  }
  const home = wayBack(graph, route[route.length - 1], start);
  return home && [...route, ...home.slice(1)];
}

/** The loop as a line in the right-hand lane. */
function laneLoop(graph: Graph, route: string[], next: () => number): Loop {
  const points: Point[] = [], heights: number[] = [];
  for (let i = 1; i < route.length; i++) {
    const a = graph.nodes.get(route[i - 1])!, b = graph.nodes.get(route[i])!, length = distance(a, b);
    if (length < .1) continue;
    const width = graph.edges[graph.adj.get(route[i - 1])!.find(l => l.to === route[i])!.edge].width;
    const lane = Math.min(width / 4, 2.6), rx = -(b[1] - a[1]) / length * lane, rz = (b[0] - a[0]) / length * lane;
    // Stop short of the corners so the lane doesn't overshoot when turning.
    const cut = Math.min(.35, 2.5 / length);
    for (const t of [cut, 1 - cut]) {
      points.push([a[0] + (b[0] - a[0]) * t + rx, a[1] + (b[1] - a[1]) * t + rz]);
      const from = graph.elevations.get(route[i - 1]) ?? 0, to = graph.elevations.get(route[i]) ?? 0;
      heights.push(from + (to - from) * t);
    }
  }
  if (points.length) { points.push(points[0]); heights.push(heights[0]); }
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + distance(points[i - 1], points[i]));
  const total = along[along.length - 1];
  const count = Math.max(1, Math.min(2, Math.floor(total / 260))), phase = next() * total;
  return { points, heights, along, speed: 7 + next() * 4,
    cars: Array.from({ length: count }, (_, i) => ({ at: phase + total * i / count, colour: Math.floor(next() * 8) })) };
}

function onLoop(loop: Loop, at: number, time: number): Vehicle {
  const total = loop.along[loop.along.length - 1];
  const pose = (s: number) => {
    s = ((s % total) + total) % total;
    let low = 1, high = loop.points.length - 1;
    while (low < high) { const mid = (low + high) >> 1; if (loop.along[mid] < s) low = mid + 1; else high = mid; }
    const a = loop.points[low - 1], b = loop.points[low], length = loop.along[low] - loop.along[low - 1];
    const t = length ? (s - loop.along[low - 1]) / length : 0;
    return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t,
      y: loop.heights[low - 1] + (loop.heights[low] - loop.heights[low - 1]) * t };
  };
  const s = at + time * loop.speed, here = pose(s), back = pose(s - 2), front = pose(s + 2);
  const heading = Math.atan2(front.x - back.x, front.z - back.z);
  return { ...here, heading, halfLength: CAR_LENGTH / 2, halfWidth: CAR_WIDTH / 2,
    vx: Math.sin(heading) * loop.speed, vz: Math.cos(heading) * loop.speed, colour: 0 };
}

/** Cars at the kerb, where a building stands behind them. */
function parkAlong(graph: Graph, edge: Edge, roads: Edge[], next: () => number,
  collides: (p: Point, y: number) => boolean, keepClear: Point[]) {
  const parked: Vehicle[] = [];
  const dx = (edge.q[0] - edge.p[0]) / edge.length, dz = (edge.q[1] - edge.p[1]) / edge.length;
  const margin = (id: string) => (graph.adj.get(id)?.length ?? 0) > 2 ? 9 : 2.5;
  const side = next() < .5 ? -1 : 1, offset = edge.width / 2 + .35;
  for (let at = margin(edge.a); at <= edge.length - margin(edge.b); at += 6.4) {
    const chance = next(), colour = Math.floor(next() * 8);
    if (chance > .4) continue;
    const t = at / edge.length, y = edge.y + (edge.y2 - edge.y) * t;
    const x = edge.p[0] + dx * at - dz * side * offset, z = edge.p[1] + dz * at + dx * side * offset;
    const body: Point[] = [[x, z], [x + dx * 2.1, z + dz * 2.1], [x - dx * 2.1, z - dz * 2.1]];
    if (keepClear.some(p => distance(p, [x, z]) < 25) || body.some(p => collides(p, y) || graph.inWater(p))) continue;
    if (roads.some(road => road !== edge && Math.abs(project([x, z], road).y - y) < 2 &&
        project([x, z], road).distance < road.width / 2 + .8)) continue;
    if (![3, 6, 10, 14].some(d => collides([x - dz * side * d, z + dx * side * d], y))) continue;
    // Facing the way the traffic on this side drives.
    const heading = Math.atan2(dx * side, dz * side);
    parked.push({ x, y, z, heading, halfLength: CAR_LENGTH / 2, halfWidth: CAR_WIDTH / 2, vx: 0, vz: 0, colour });
  }
  return parked;
}

// The point in a box's own frame: along its length and across it.
const local = (p: Point, box: Box): Point => {
  const dx = p[0] - box.x, dz = p[1] - box.z, sin = Math.sin(box.heading), cos = Math.cos(box.heading);
  return [dx * sin + dz * cos, dx * cos - dz * sin];
};
export function boxDistance(p: Point, box: Box) {
  const [along, across] = local(p, box);
  return Math.hypot(Math.max(0, Math.abs(along) - box.halfLength), Math.max(0, Math.abs(across) - box.halfWidth));
}
const touching = (p: Point, y: number, box: Box) =>
  Math.abs(y - box.y) < 2 && Math.abs(p[0] - box.x) < 9 && Math.abs(p[1] - box.z) < 9 && boxDistance(p, box) < RADIUS;

export const lifeBoxes = (life: Life) => [...life.trams.flatMap(t => t.sections), ...life.moving, ...life.parked];

/** Moves the car out of whatever drove or stood in its way, and takes the speed out of the impact. */
export function pushOut(car: Car, boxes: Box[], free: (p: Point, y: number) => boolean): Car {
  let next = car;
  for (const box of boxes) {
    if (!touching([next.x, next.z], next.y, box)) continue;
    const [along, across] = local([next.x, next.z], box);
    let u = along - Math.max(-box.halfLength, Math.min(box.halfLength, along));
    let v = across - Math.max(-box.halfWidth, Math.min(box.halfWidth, across));
    let depth = RADIUS - Math.hypot(u, v);
    if (!u && !v) { v = Math.sign(across) || 1; depth = box.halfWidth - Math.abs(across) + RADIUS; }
    const length = Math.hypot(u, v), sin = Math.sin(box.heading), cos = Math.cos(box.heading);
    const nx = (u * sin + v * cos) / length, nz = (u * cos - v * sin) / length;
    const p: Point = [next.x + nx * (depth + .01), next.z + nz * (depth + .01)];
    const into = (next.vx - box.vx) * nx + (next.vz - box.vz) * nz;
    const vx = into < 0 ? next.vx - nx * into * 1.25 : next.vx, vz = into < 0 ? next.vz - nz * into * 1.25 : next.vz;
    const moved = free(p, next.y);
    next = { ...next, x: moved ? p[0] : next.x, z: moved ? p[1] : next.z, vx, vz, yawRate: next.yawRate * .8,
      hits: next.hits + (into < -3 ? 1 : 0),
      speed: Math.hypot(vx, vz) * (vx * Math.sin(next.heading) + vz * Math.cos(next.heading) < 0 ? -1 : 1) };
  }
  return next;
}

/** Trams, driving cars and parked cars around the player, as a function of race time. */
export function createTraffic(routes: TramRoute[], keepClear: Point[]) {
  const cells = new Map<string, Cell>();
  let byCell: Map<string, Edge[]> | null = null, indexed: Graph | null = null, size = 0;

  const index = (graph: Graph) => {
    if (indexed === graph && size === graph.edges.length) return byCell!;
    indexed = graph; size = graph.edges.length; byCell = new Map();
    for (const e of graph.edges) {
      if (!e || !drivable(graph, e)) continue;
      const key = `${Math.floor((e.p[0] + e.q[0]) / 2 / CELL)},${Math.floor((e.p[1] + e.q[1]) / 2 / CELL)}`;
      const list = byCell.get(key);
      if (list) list.push(e); else byCell.set(key, [e]);
    }
    return byCell;
  };

  const build = (graph: Graph, cx: number, cz: number, roads: Edge[], nearby: Edge[],
    collides: (p: Point, y: number) => boolean): Cell => {
    const next = random(cx, cz), loops: Loop[] = [];
    for (let attempt = 0; attempt < 4 && loops.length < 1; attempt++) {
      const route = findLoop(graph, roads[Math.floor(next() * roads.length)], next);
      if (route) { const loop = laneLoop(graph, route, next); if (loop.along[loop.along.length - 1] > 120) loops.push(loop); }
    }
    const parked = roads.filter(e => STREETS.has(e.kind) && !e.bridge)
      .flatMap(e => parkAlong(graph, e, nearby, next, collides, keepClear));
    return { loops, parked };
  };

  return {
    /** What moves within reach of `centre` at race time `time`. */
    at(graph: Graph, centre: Point, time: number, collides: (p: Point, y: number) => boolean): Life {
      const trams = tramsAt(routes, time, centre, TRAM_RANGE, graph);
      const moving: Vehicle[] = [], parked: Vehicle[] = [];
      let budget = 2;
      const fromX = Math.floor((centre[0] - RANGE) / CELL), toX = Math.floor((centre[0] + RANGE) / CELL);
      const fromZ = Math.floor((centre[1] - RANGE) / CELL), toZ = Math.floor((centre[1] + RANGE) / CELL);
      for (let cx = fromX; cx <= toX; cx++) for (let cz = fromZ; cz <= toZ; cz++) {
        const key = `${cx},${cz}`;
        let cell = cells.get(key);
        if (!cell) {
          // Building a patch takes a moment, so only a couple are added per call.
          if (!budget) continue;
          const roads = index(graph).get(key);
          if (!roads) continue;
          budget--;
          const nearby: Edge[] = [];
          for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) nearby.push(...index(graph).get(`${cx + i},${cz + j}`) ?? []);
          cell = build(graph, cx, cz, roads, nearby, collides);
          cells.set(key, cell);
        }
        for (const loop of cell.loops) for (const { at, colour } of loop.cars) {
          const car = onLoop(loop, at, time);
          car.colour = colour;
          // A car that would be inside a tram, or on top of the player at the start, is left out.
          if (time < 8 && keepClear.some(p => distance(p, [car.x, car.z]) < 30)) continue;
          if (trams.some(tram => tram.sections.some(s => Math.abs(s.x - car.x) < 9 && Math.abs(s.z - car.z) < 9 &&
              boxDistance([car.x, car.z], s) < 1.2))) continue;
          moving.push(car);
        }
        parked.push(...cell.parked.filter(car => !trams.some(tram => tram.sections.some(s =>
          Math.abs(s.x - car.x) < 9 && Math.abs(s.z - car.z) < 9 && boxDistance([car.x, car.z], s) < 1.2))));
      }
      return { trams, moving, parked };
    }
  };
}
