import { Graph, cellKey, distance, project } from "./graph";
import { Point } from "./model";

export const TRAM_LENGTH = 30, TRAM_WIDTH = 2.4, TRAM_HEIGHT = 3.5;
const HALF_LENGTH = TRAM_LENGTH / 2, HALF_WIDTH = TRAM_WIDTH / 2;
const SPACING = 180, CLEARANCE = 30, RADIUS = 1.1;
export type Tram = { x: number; y: number; z: number; heading: number };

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

// The point in the tram's own frame: along its length and across it.
const local = (p: Point, tram: Tram): Point => {
  const dx = p[0] - tram.x, dz = p[1] - tram.z, sin = Math.sin(tram.heading), cos = Math.cos(tram.heading);
  return [dx * sin + dz * cos, dx * cos - dz * sin];
};
export function tramDistance(p: Point, tram: Tram) {
  const [along, across] = local(p, tram);
  return Math.hypot(Math.max(0, Math.abs(along) - HALF_LENGTH), Math.max(0, Math.abs(across) - HALF_WIDTH));
}

function pointAt(line: Point[], at: number): Point {
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], length = distance(a, b);
    if (at <= length && length) return [a[0] + (b[0] - a[0]) * at / length, a[1] + (b[1] - a[1]) * at / length];
    at -= length;
  }
  return line[line.length - 1];
}

/** Parks trams on straight, street-level track. Deterministic, so every player meets the same obstacles. */
export function placeTrams(lines: Point[][], graph: Graph, blocked: (p: Point, y: number) => boolean, keepClear: Point[] = []) {
  const trams: Tram[] = [];
  for (const line of lines) {
    const total = line.reduce((sum, p, i) => i ? sum + distance(line[i - 1], p) : 0, 0);
    for (let at = HALF_LENGTH; at <= total - HALF_LENGTH; at += 10) {
      const a = pointAt(line, at - HALF_LENGTH), b = pointAt(line, at + HALF_LENGTH), span = distance(a, b);
      if (span < TRAM_LENGTH - .5) continue;
      const tram: Tram = { x: (a[0] + b[0]) / 2, y: 0, z: (a[1] + b[1]) / 2, heading: Math.atan2(b[0] - a[0], b[1] - a[1]) };
      if (trams.some(other => distance([other.x, other.z], [tram.x, tram.z]) < SPACING) ||
          keepClear.some(p => tramDistance(p, tram) < CLEARANCE)) continue;
      const fits = Array.from({ length: 11 }, (_, i) => pointAt(line, at - HALF_LENGTH + i * 3)).every(p => {
        const height = trackHeight(graph, p);
        return Math.abs(local(p, tram)[1]) < .6 && height !== null && Math.abs(height) < .1 && !blocked(p, 0);
      });
      if (fits) trams.push(tram);
    }
  }
  return trams;
}

export function tramObstacles(trams: Tram[]) {
  const hit = (p: Point, y: number) =>
    trams.find(tram => Math.abs(y - tram.y) < 2 && tramDistance(p, tram) < RADIUS);
  return {
    trams,
    collides: (p: Point, y: number) => !!hit(p, y),
    contactNormal(p: Point, y: number, from: Point): Point | null {
      const tram = hit(p, y);
      if (!tram) return null;
      const [along, across] = local(from, tram);
      let u = along - Math.max(-HALF_LENGTH, Math.min(HALF_LENGTH, along));
      let v = across - Math.max(-HALF_WIDTH, Math.min(HALF_WIDTH, across));
      if (!u && !v) v = Math.sign(across) || 1;
      const length = Math.hypot(u, v), sin = Math.sin(tram.heading), cos = Math.cos(tram.heading);
      return [(u * sin + v * cos) / length, (u * cos - v * sin) / length];
    }
  };
}
