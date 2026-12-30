import { Building } from "./buildings";
import { cellKey } from "./graph";
import { Point } from "./model";
import { assetPath } from "./runtime";

/** Roof corners as x, z, height above ground, all in decimetres. */
export type Lod2 = Record<string, number[][]>;
export type Corner = [x: number, z: number, height: number];
export type Shaped = Building & { roofs?: Corner[][] };
export type Wall = { a: Corner; b: Corner; baseA: number; baseB: number };

/** The LoD2 file of a bundled city, or nothing if it is missing or belongs to another snapshot. */
export async function fetchLod2(city: string, version: string, signal?: AbortSignal): Promise<Lod2 | undefined> {
  try {
    const response = await fetch(assetPath(`/data/${city}-lod2.json`), { signal });
    const file = response.ok ? await response.json() : null;
    return file?.version === version ? file.buildings : undefined;
  } catch { return undefined; }
}

/** Shifts roof corners into another map frame. */
export function moveLod2(lod2: Lod2 | undefined, move: (p: Point) => Point): Lod2 | undefined {
  return lod2 && Object.fromEntries(Object.entries(lod2).map(([id, roofs]) => [id, roofs.map(flat => {
    const next = [...flat];
    for (let i = 0; i + 2 < flat.length; i += 3) {
      const [x, z] = move([flat[i] / 10, flat[i + 1] / 10]);
      next[i] = x * 10; next[i + 1] = z * 10;
    }
    return next;
  })]));
}

/**
 * The buildings as drawn: those with LoD2 data take its roof outlines and height. This is for
 * visuals only; collisions keep the OpenStreetMap footprints.
 */
export function withLod2({ buildings, cells }: { buildings: Building[]; cells: Map<string, Building[]> }, lod2?: Lod2) {
  const shaped = new Map<string, Shaped>();
  const list: Shaped[] = buildings.map(building => {
    const data = lod2?.[building.id];
    if (!data) return building;
    const roofs = data.map(flat => {
      const ring: Corner[] = [];
      for (let i = 0; i + 2 < flat.length; i += 3) ring.push([flat[i] / 10, flat[i + 1] / 10, flat[i + 2] / 10]);
      return ring;
    });
    const polygons = roofs.map(ring => ({ outer: [...ring, ring[0]].map(([x, z]): Point => [x, z]), holes: [] }));
    const next = { ...building, roofs, polygons, minHeight: 0, height: Math.max(...roofs.flat().map(c => c[2])) };
    shaped.set(building.id, next);
    return next;
  });
  if (!shaped.size) return { buildings: list, cells: cells as Map<string, Shaped[]> };
  // Roofs may overhang the mapped footprint, so file them under every cell they reach.
  const next = new Map<string, Shaped[]>();
  const file = (key: string, building: Shaped) => {
    const entry = next.get(key);
    if (!entry) next.set(key, [building]); else if (!entry.includes(building)) entry.push(building);
  };
  for (const [key, entry] of cells) for (const building of entry) file(key, shaped.get(building.id) ?? building);
  for (const building of shaped.values())
    for (const { outer } of building.polygons) for (const point of outer) file(cellKey(...point), building);
  return { buildings: list, cells: next };
}

/**
 * Walls under a set of roofs. Roof rings wind the same way, so an edge shared by two roofs runs
 * in opposite directions: level neighbours need no wall, and a higher one needs only the step.
 */
export function wallsUnder(roofs: Corner[][]) {
  const key = ([ax, az]: Corner, [bx, bz]: Corner) => `${ax},${az},${bx},${bz}`;
  const edges = new Map<string, [Corner, Corner]>();
  for (const ring of roofs) ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    edges.set(key(a, b), [a, b]);
  });
  const walls: Wall[] = [];
  for (const [a, b] of edges.values()) {
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < .05) continue;
    const other = edges.get(key(b, a));
    if (!other) { walls.push({ a, b, baseA: 0, baseB: 0 }); continue; }
    const baseA = other[1][2], baseB = other[0][2];
    if (a[2] - baseA > .2 || b[2] - baseB > .2)
      walls.push({ a, b, baseA: Math.min(baseA, a[2]), baseB: Math.min(baseB, b[2]) });
  }
  return walls;
}

/**
 * Joins straight runs of walls (the two halves under a gable, say) so windows are laid out
 * across the whole face. Returns each wall with its offset, the face length and the eave height.
 */
export function faces(walls: Wall[]) {
  const key = (c: Corner) => `${c[0]},${c[1]}`;
  const direction = ({ a, b }: Wall) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  const straight = (p: Wall, q: Wall) => Math.abs(Math.atan2(Math.sin(direction(q) - direction(p)),
    Math.cos(direction(q) - direction(p)))) < .04;
  const starting = new Map(walls.map(wall => [key(wall.a), wall]));
  const next = new Map<Wall, Wall>(), followed = new Set<Wall>();
  for (const wall of walls) {
    const after = starting.get(key(wall.b));
    if (after && after !== wall && straight(wall, after) && !followed.has(after)) { next.set(wall, after); followed.add(after); }
  }
  const seen = new Set<Wall>(), result: (Wall & { u: number; length: number; top: number })[] = [];
  // Runs begin at walls nothing leads into; the second pass catches closed loops.
  for (const first of [...walls.filter(w => !followed.has(w)), ...walls]) {
    const run: Wall[] = [];
    for (let wall: Wall | undefined = first; wall && !seen.has(wall); wall = next.get(wall)) { seen.add(wall); run.push(wall); }
    if (!run.length) continue;
    const size = (w: Wall) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
    const length = run.reduce((sum, w) => sum + size(w), 0), top = Math.min(...run.flatMap(w => [w.a[2], w.b[2]]));
    let u = 0;
    for (const wall of run) { result.push({ ...wall, u, length, top }); u += size(wall); }
  }
  return result;
}
