import { Point, Snapshot } from "./model";
import { cellKey, distance, roadWidth } from "./graph";
type SourceBuilding = Snapshot["buildings"][number];
export type Building = SourceBuilding & { height: number; minHeight: number };
function meters(raw?: string): number | undefined {
  if (!raw) return;
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(m|ft|')?$/);
  if (!match) return;
  const value = Number(match[1]) * (match[2] === "ft" || match[2] === "'" ? 0.3048 : 1);
  return Number.isFinite(value) ? value : undefined;
}
export function buildingHeight(tags: Record<string, string>) {
  const levels = meters(tags["building:levels"]);
  const roof = meters(tags["roof:height"]) ?? (meters(tags["roof:levels"]) ?? 0) * 3;
  const height = Math.min(300, Math.max(3, meters(tags.height) ?? (levels !== undefined ? levels * 3 + roof : 12)));
  const minHeight = Math.min(height - 1, meters(tags.min_height) ?? (meters(tags["building:min_level"]) ?? 0) * 3);
  return { height, minHeight };
}
export function inside(p: Point, ring: Point[]) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}
function nearRing(p: Point, ring: Point[], radius: number) {
  return ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length], len = distance(a, b) ** 2;
    const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len)) : 0;
    return distance(p, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]) < radius;
  });
}
function ringDistance(p: Point, ring: Point[]) {
  let closest = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], dx = b[0] - a[0], dz = b[1] - a[1];
    const length2 = dx * dx + dz * dz;
    const t = length2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / length2)) : 0;
    closest = Math.min(closest, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dz * t));
  }
  return closest;
}
function buildingDistance(p: Position, building: Building) {
  const point: Point = [p.x, p.z];
  let horizontal = Infinity;
  for (const polygon of building.polygons) {
    if (!inside(point, polygon.outer)) horizontal = Math.min(horizontal, ringDistance(point, polygon.outer));
    else {
      const hole = polygon.holes.find(ring => inside(point, ring));
      horizontal = Math.min(horizontal, hole ? ringDistance(point, hole) : 0);
    }
  }
  return Math.hypot(horizontal, Math.max(building.minHeight - p.y, p.y - building.height, 0));
}
export function hitsBuilding(p: Point, y: number, building: Building, radius = 1.1) {
  if (y + 1.2 < building.minHeight || y > building.height) return false;
  return building.polygons.some(poly => {
    const outer = inside(p, poly.outer) || nearRing(p, poly.outer, radius);
    return outer && !poly.holes.some(h => inside(p, h) && !nearRing(p, h, radius));
  });
}
type Position = { x: number; y: number; z: number };
// Fade near the camera and around the sight line, before a wall actually blocks the car.
export function occluders(cells: Map<string, Building[]>, camera: Position, car: Position, heading: number) {
  const hidden = new Map<string, number>();
  const sample = (p: Position, near: number, far: number) => {
    const seen = new Set<string>();
    for (let x = Math.floor((p.x - far) / 64); x <= Math.floor((p.x + far) / 64); x++)
      for (let z = Math.floor((p.z - far) / 64); z <= Math.floor((p.z + far) / 64); z++)
        for (const building of cells.get(`${x},${z}`) ?? []) {
          if (seen.has(building.id) || hidden.get(building.id) === 1) continue;
          seen.add(building.id);
          const t = Math.max(0, Math.min(1, (buildingDistance(p, building) - near) / (far - near)));
          const amount = 1 - t * t * (3 - 2 * t);
          if (amount > (hidden.get(building.id) ?? 0)) hidden.set(building.id, amount);
        }
  };
  sample(camera, 2, 12);
  const sideX = Math.cos(heading) * 1.6, sideZ = -Math.sin(heading) * 1.6;
  for (const side of [-1, 0, 1]) {
    const dx = car.x + sideX * side - camera.x, dy = car.y + 1 - camera.y, dz = car.z + sideZ * side - camera.z;
    const steps = Math.ceil(Math.hypot(dx, dy, dz));
    for (let i = 0; i < steps; i++) {
      const t = i / steps, x = camera.x + dx * t, y = camera.y + dy * t, z = camera.z + dz * t;
      sample({ x, y, z }, .5, 4);
    }
  }
  return hidden;
}
// A barrier mapped on a road closes its whole width; elsewhere it's a single post.
export function barrierPosts(data: Snapshot) {
  const mapped = data.barriers ?? [], key = (p: Point) => `${p[0]},${p[1]}`;
  const wanted = new Set(mapped.map(key)), across = new Map<string, Point[]>();
  for (const road of data.roads) road.nodes.forEach((id, i) => {
    const p = data.nodes[id];
    if (!p || !wanted.has(key(p)) || across.has(key(p))) return;
    const a = data.nodes[road.nodes[i - 1] ?? id], b = data.nodes[road.nodes[i + 1] ?? id];
    const length = distance(a, b) || 1, side: Point = [-(b[1] - a[1]) / length, (b[0] - a[0]) / length];
    const half = roadWidth(road.tags) / 2, steps = Math.ceil(half * 2 / 1.6);
    across.set(key(p), Array.from({ length: steps + 1 }, (_, n) => {
      const offset = -half + half * 2 * n / steps;
      return [p[0] + side[0] * offset, p[1] + side[1] * offset];
    }));
  });
  return mapped.flatMap(p => across.get(key(p)) ?? [p]);
}
// Bridge piers are often mapped as plain buildings (Alte Brücke in Frankfurt). Without a mapped
// height they would get the default one and wall off the deck that runs across them.
function bridgePiers(data: Snapshot, candidates: Building[]) {
  const samples: Point[] = [];
  for (const road of data.roads) {
    if (!road.tags.bridge || road.tags.bridge === "no") continue;
    for (let i = 1; i < road.nodes.length; i++) {
      const a = data.nodes[road.nodes[i - 1]], b = data.nodes[road.nodes[i]];
      if (!a || !b) continue;
      const steps = Math.max(1, Math.ceil(distance(a, b) / 2));
      for (let n = 0; n <= steps; n++) samples.push([a[0] + (b[0] - a[0]) * n / steps, a[1] + (b[1] - a[1]) * n / steps]);
    }
  }
  return new Set(samples.length ? candidates.filter(building => building.polygons.some(poly => {
    const xs = poly.outer.map(p => p[0]), zs = poly.outer.map(p => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
    return samples.some(p => p[0] >= minX && p[0] <= maxX && p[1] >= minZ && p[1] <= maxZ &&
      inside(p, poly.outer) && !poly.holes.some(hole => inside(p, hole)));
  })) : []);
}
export function prepareBuildings(data: Snapshot) {
  const posts = barrierPosts(data), postCells = new Map<string, Point[]>();
  for (const post of posts) for (let x = Math.floor((post[0] - 2) / 64); x <= Math.floor((post[0] + 2) / 64); x++)
    for (let z = Math.floor((post[1] - 2) / 64); z <= Math.floor((post[1] + 2) / 64); z++) {
      const cell = postCells.get(`${x},${z}`);
      if (cell) cell.push(post); else postCells.set(`${x},${z}`, [post]);
    }
  const hitPost = (p: Point, y: number) => Math.abs(y) < 1
    ? (postCells.get(cellKey(...p)) ?? []).find(post => distance(p, post) < 1.25) : undefined;
  const all: Building[] = data.buildings.map(b => ({ ...b, ...buildingHeight(b.tags) }));
  // A mapped part replaces its containing outline to avoid solid filled courtyards
  // and a second roof through the mapped parts. A part without any height says nothing
  // about its volume, and drawing it at the default height walls off the street below.
  const isPart = (b: Building) => !!b.tags["building:part"] && b.tags["building:part"] !== "no";
  const sized = (b: Building) => ["height", "building:levels", "min_height", "building:min_level"].some(k => b.tags[k]);
  const parts = all.filter(b => isPart(b) && sized(b));
  const underDeck = bridgePiers(data, all.filter(b => !sized(b)));
  const buildings = all.filter(b => parts.includes(b) || !underDeck.has(b) && !(isPart(b) && !sized(b)) &&
    !parts.some(part => part.polygons.some(p => b.polygons.some(outline => inside(p.outer[0], outline.outer)))));
  const cells = new Map<string, Building[]>();
  for (const b of buildings) for (const poly of b.polygons) {
    const xs = poly.outer.map(p => p[0]), zs = poly.outer.map(p => p[1]);
    for (let x = Math.floor((Math.min(...xs) - 2) / 64); x <= Math.floor((Math.max(...xs) + 2) / 64); x++)
      for (let z = Math.floor((Math.min(...zs) - 2) / 64); z <= Math.floor((Math.max(...zs) + 2) / 64); z++) {
        const key = `${x},${z}`, list = cells.get(key) ?? [];
        if (!list.includes(b)) list.push(b);
        cells.set(key, list);
      }
  }
  const collides = (p: Point, y: number) =>
    !!hitPost(p, y) || (cells.get(cellKey(...p)) ?? []).some(b => hitsBuilding(p, y, b));
  const contactNormal = (p: Point, y: number, from: Point): Point | null => {
    let closest: Point | null = null, best = Infinity;
    const post = hitPost(p, y);
    if (post) {
      best = distance(from, post);
      if (best > 1e-8) closest = [(from[0] - post[0]) / best, (from[1] - post[1]) / best];
    }
    for (const building of cells.get(cellKey(...p)) ?? []) {
      if (!hitsBuilding(p, y, building)) continue;
      for (const poly of building.polygons) for (const ring of [poly.outer, ...poly.holes]) {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], b = ring[(i + 1) % ring.length];
          const dx = b[0] - a[0], dz = b[1] - a[1], length2 = dx * dx + dz * dz;
          if (!length2) continue;
          const t = Math.max(0, Math.min(1, ((from[0] - a[0]) * dx + (from[1] - a[1]) * dz) / length2));
          const x = from[0] - (a[0] + dx * t), z = from[1] - (a[1] + dz * t);
          const d = Math.hypot(x, z);
          if (d > 1e-8 && d < best) { best = d; closest = [x / d, z / d]; }
        }
      }
    }
    return closest;
  };
  return { buildings, cells, collides, contactNormal, posts };
}
