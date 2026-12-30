import { Graph, cellKey, distance, project } from "./graph";
import { Point } from "./model";

export type Pose = { x: number; y: number; z: number; heading: number };
/** A moving or parked obstacle: an oriented box on the ground with its velocity. */
export type Box = Pose & { halfLength: number; halfWidth: number; vx: number; vz: number };

export const TRAM_WIDTH = 2.4;
// Centres of the three articulated sections, front first, ahead of and behind the middle.
export const TRAM_SECTIONS = [9.9, 0, -9.9];
const SECTION_HALF = [5.1, 4.8, 5.1];
// From the middle of the track to the middle of its platform.
export const PLATFORM_OFFSET = TRAM_WIDTH / 2 + 1.15;
export const TRAM_SPEED = 11, TRAM_DWELL = 12, TRAM_HEADWAY = 240, ACCELERATION = 1.1;

export type TramFile = { routes: { ref: string; to: string; line: Point[]; stops: [number, string][] }[] };
type Leg = { from: number; to: number; depart: number; arrive: number };
export type TramRoute = {
  ref: string; to: string; line: Point[]; along: number[]; legs: Leg[]; trip: number; period: number; offset: number;
  stops: [number, string][]; min: Point; max: Point;
};
export type Tram = { route: TramRoute; sections: Box[] };

const hash = (text: string) => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;
const travelTime = (length: number) => length >= TRAM_SPEED ** 2 / ACCELERATION
  ? length / TRAM_SPEED + TRAM_SPEED / ACCELERATION : 2 * Math.sqrt(length / ACCELERATION);

// Distance covered after `t` seconds of a stop-to-stop run that accelerates, cruises and brakes.
function progress(length: number, total: number, t: number): number {
  if (t > total / 2) return length - progress(length, total, total - t);
  const ramp = Math.min(TRAM_SPEED / ACCELERATION, total / 2);
  return t <= ramp ? ACCELERATION * t * t / 2 : ACCELERATION * ramp * ramp / 2 + TRAM_SPEED * (t - ramp);
}

// Stop distances in the data file are measured with this fixed projection.
const fileLength = (line: Point[]) => line.reduce((sum, p, i) => i ? sum + Math.hypot(
  (p[0] - line[i - 1][0]) * 111320 * Math.cos(50 * Math.PI / 180), (p[1] - line[i - 1][1]) * 111320) : 0, 0);

/** Turns the OSM routes into timetabled lines in the local frame of `origin`. */
export function prepareRoutes(file: TramFile, origin: Point): TramRoute[] {
  const east = 111320 * Math.cos(origin[1] * Math.PI / 180);
  return file.routes.map(route => {
    const line = route.line.map(([lon, lat]): Point => [(lon - origin[0]) * east, -(lat - origin[1]) * 111320]);
    const along = [0];
    for (let i = 1; i < line.length; i++) along.push(along[i - 1] + distance(line[i - 1], line[i]));
    const fit = along[along.length - 1] / fileLength(route.line);
    const stops = route.stops.map(([at, name]): [number, string] => [at * fit, name]);
    const legs: Leg[] = [];
    let clock = 0;
    for (let i = 1, from = stops[0][0]; i < stops.length; i++) {
      const to = stops[i][0];
      // Platforms mapped twice in a row count as one stop.
      if (to - from < 20) continue;
      const depart = clock + TRAM_DWELL, arrive = depart + travelTime(to - from);
      legs.push({ from, to, depart, arrive });
      clock = arrive; from = to;
    }
    const trip = clock + TRAM_DWELL;
    const xs = line.map(p => p[0]), zs = line.map(p => p[1]);
    return {
      ref: route.ref, to: route.to, line, along, legs, stops, trip,
      period: Math.max(1, Math.ceil(trip / TRAM_HEADWAY)) * TRAM_HEADWAY,
      offset: hash(`${route.ref}>${route.to}`) % TRAM_HEADWAY,
      min: [Math.min(...xs), Math.min(...zs)] as Point, max: [Math.max(...xs), Math.max(...zs)] as Point
    };
  }).filter(route => route.legs.length);
}

/** Metres along the route `tau` seconds after entering service: standing at stops, moving between them. */
export function distanceAt(route: TramRoute, tau: number) {
  let low = 0, high = route.legs.length - 1;
  while (low < high) { const mid = (low + high) >> 1; if (route.legs[mid].arrive < tau) low = mid + 1; else high = mid; }
  const leg = route.legs[low];
  if (tau <= leg.depart) return leg.from;
  if (tau >= leg.arrive) return leg.to;
  return leg.from + progress(leg.to - leg.from, leg.arrive - leg.depart, tau - leg.depart);
}

function pointAt({ line, along }: TramRoute, at: number): Point {
  let low = 1, high = line.length - 1;
  while (low < high) { const mid = (low + high) >> 1; if (along[mid] < at) low = mid + 1; else high = mid; }
  const a = line[low - 1], b = line[low], length = along[low] - along[low - 1];
  // Ends extend straight on, so a tram at a terminus doesn't fold up.
  const t = length ? (at - along[low - 1]) / length : 0;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** Height of the street a track runs on; null over water, where rail-only bridges aren't modelled. */
export function trackHeight(graph: Graph, [x, z]: Point) {
  let height: number | null = null, best = Infinity;
  for (const edge of graph.cells.get(cellKey(x, z)) ?? []) {
    if (!edge.enabled) continue;
    const found = project([x, z], edge);
    if (found.distance < edge.width / 2 + 3 && found.distance < best) { best = found.distance; height = found.y; }
  }
  return height ?? (graph.inWater([x, z]) ? null : 0);
}

/** A platform beside the track at every stop, on the right of travel; lines sharing a stop share it. */
export function tramPlatforms(routes: TramRoute[], graph: Graph) {
  const platforms: (Pose & { name: string })[] = [], nearby = new Map<string, (Pose & { name: string })[]>();
  for (const route of routes) for (const [at, name] of route.stops) {
    const [x, z] = pointAt(route, at), back = pointAt(route, at - 4), front = pointAt(route, at + 4);
    const heading = Math.atan2(front[0] - back[0], front[1] - back[1]);
    const y = trackHeight(graph, [x, z]);
    if (y === null) continue;
    const same = nearby.get(name) ?? [];
    const platform = { x: x - Math.cos(heading) * PLATFORM_OFFSET, y, z: z + Math.sin(heading) * PLATFORM_OFFSET, heading, name };
    if (same.some(p => Math.hypot(p.x - platform.x, p.z - platform.z) < 30 && Math.cos(p.heading - heading) > .5)) continue;
    same.push(platform); nearby.set(name, same); platforms.push(platform);
  }
  return platforms;
}

/** Every tram within `radius` of a point, at race time `time`. The same for every player. */
export function tramsAt(routes: TramRoute[], time: number, [x, z]: Point, radius: number, graph?: Graph) {
  const trams: Tram[] = [];
  for (const route of routes) {
    if (x < route.min[0] - radius || x > route.max[0] + radius || z < route.min[1] - radius || z > route.max[1] + radius) continue;
    for (let k = 0; k < route.period / TRAM_HEADWAY; k++) {
      const tau = (time + route.offset + k * TRAM_HEADWAY) % route.period;
      if (tau > route.trip) continue;
      const s = distanceAt(route, tau), centre = pointAt(route, s);
      if (Math.hypot(centre[0] - x, centre[1] - z) > radius) continue;
      const speed = (distanceAt(route, Math.min(tau + .25, route.trip)) - s) / .25;
      const sections = TRAM_SECTIONS.map((offset, i): Box => {
        const at = s + offset, p = pointAt(route, at), back = pointAt(route, at - 4), front = pointAt(route, at + 4);
        const heading = Math.atan2(front[0] - back[0], front[1] - back[1]);
        return { x: p[0], z: p[1], y: (graph && trackHeight(graph, p)) || 0, heading,
          halfLength: SECTION_HALF[i], halfWidth: TRAM_WIDTH / 2, vx: Math.sin(heading) * speed, vz: Math.cos(heading) * speed };
      });
      // Lines sharing a track never run inside one another.
      const middle = sections[1];
      if (trams.some(({ sections: [, other] }) => Math.hypot(other.x - middle.x, other.z - middle.z) < 24 &&
          Math.cos(other.heading - middle.heading) > .7)) continue;
      trams.push({ route, sections });
    }
  }
  return trams;
}
