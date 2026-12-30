// The live counterpart of scripts/import_trams.py, for areas the Hessian tram file doesn't reach.
import { Point } from "../model";
import type { TramFile } from "../trams";
import type { Element } from "./osmFeatures";

// The projection stop distances are measured in, shared with prepareRoutes.
const EAST = 111320 * Math.cos(50 * Math.PI / 180), NORTH = 111320;
const metres = (a: Point, b: Point) => Math.hypot((a[0] - b[0]) * EAST, (a[1] - b[1]) * NORTH);
const length = (line: Point[]) => line.reduce((sum, p, i) => i ? sum + metres(line[i - 1], p) : 0, 0);

export const tramQuery = (bbox: string) =>
  `[out:json][timeout:25][maxsize:33554432];relation["type"="route"]["route"="tram"](${bbox});(._;>;);out body;`;

/** The longest connected run of a route's ways, each turned to continue from the one before. */
function stitch(ways: number[][], position: (id: number) => Point) {
  const runs: number[][] = [];
  let run: number[] = [];
  for (const way of ways) {
    if (!run.length) { run = [...way]; continue; }
    const ends = [way[0], way[way.length - 1]];
    // The first way may have been taken backwards.
    if (!ends.includes(run[run.length - 1]) && ends.includes(run[0])) run.reverse();
    if (way[0] === run[run.length - 1]) run.push(...way.slice(1));
    else if (way[way.length - 1] === run[run.length - 1]) run.push(...[...way].reverse().slice(1));
    else { runs.push(run); run = [...way]; }
  }
  runs.push(run);
  return runs.map(r => r.map(position)).reduce((best, line) => length(line) > length(best) ? line : best, []);
}

/** Metres along the line at which the tram stops, with the stop's name. */
function distancesOf(line: Point[], stops: { at: Point; name: string }[]) {
  const found: [number, string][] = [];
  for (const stop of stops) {
    let best = 30, at: number | null = null, walked = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], dx = (line[i][0] - a[0]) * EAST, dy = (line[i][1] - a[1]) * NORTH, size = Math.hypot(dx, dy);
      if (size) {
        const x = (stop.at[0] - a[0]) * EAST, y = (stop.at[1] - a[1]) * NORTH;
        const t = Math.max(0, Math.min(1, (x * dx + y * dy) / size ** 2)), gap = Math.hypot(x - dx * t, y - dy * t);
        if (gap < best) { best = gap; at = walked + size * t; }
      }
      walked += size;
    }
    if (at !== null) found.push([Math.round(at * 10) / 10, stop.name]);
  }
  return found.sort((a, b) => a[0] - b[0]);
}

export function convertRoutes(elements: Element[]): TramFile {
  const nodes = new Map<number, Extract<Element, { type: "node" }>>(), ways = new Map<number, number[]>();
  for (const e of elements) {
    if (e.type === "node") nodes.set(e.id, e);
    else if (e.type === "way" && e.tags?.railway === "tram") ways.set(e.id, e.nodes);
  }
  const position = (id: number): Point => [Math.round(nodes.get(id)!.lon * 1e6) / 1e6, Math.round(nodes.get(id)!.lat * 1e6) / 1e6];
  const lines = new Map<string, TramFile["routes"]>();
  for (const e of elements) {
    if (e.type !== "relation" || e.tags?.route !== "tram" || !e.tags.ref) continue;
    const tracks = e.members.filter(m => m.type === "way" && !m.role.startsWith("platform"))
      .flatMap(m => { const way = ways.get(m.ref)?.filter(id => nodes.has(id)); return way?.length ? [way] : []; });
    const line = stitch(tracks, position);
    if (line.length < 2) continue;
    const stops = distancesOf(line, e.members.filter(m => m.type === "node" && m.role.startsWith("stop") && nodes.has(m.ref))
      .map(m => ({ at: position(m.ref), name: nodes.get(m.ref)!.tags?.name ?? "" })));
    if (stops.length < 2) continue;
    const ref = e.tags.ref.slice(0, 8);
    lines.set(ref, [...lines.get(ref) ?? [], { ref, to: (e.tags.to || stops[stops.length - 1][1]).slice(0, 60), line, stops }]);
  }
  // One variant for each direction: the fullest one towards each of two destinations.
  return { routes: [...lines.keys()].sort().flatMap(ref => {
    const kept = new Map<string, TramFile["routes"][number]>();
    for (const route of lines.get(ref)!.sort((a, b) => b.stops.length - a.stops.length || (a.to < b.to ? -1 : 1)))
      if (kept.size < 2 && !kept.has(route.to)) kept.set(route.to, route);
    return [...kept.values()];
  }) };
}
