import { Car, targetNode } from "@/lib/driving";
import { Graph } from "@/lib/graph";
import { Challenge, Point, Snapshot } from "@/lib/model";
import { WaterPolygon } from "@/lib/water";

export type Bounds = { minX: number; minZ: number; maxX: number; maxZ: number };
const extents = new WeakMap<Graph, Bounds>();
function extent(graph: Graph) {
  let bounds = extents.get(graph);
  if (!bounds) {
    bounds = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
    for (const id of graph.component) {
      const [x, z] = graph.nodes.get(id)!;
      bounds = { minX: Math.min(bounds.minX, x), minZ: Math.min(bounds.minZ, z), maxX: Math.max(bounds.maxX, x), maxZ: Math.max(bounds.maxZ, z) };
    }
    extents.set(graph, bounds);
  }
  return bounds;
}

// Shows the whole area from afar, then closes in so the car and destination stay framed.
export function minimapView(bounds: Bounds, car: Point, goal: Point) {
  const full = Math.max(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);
  const span = Math.min(full, Math.max(Math.abs(car[0] - goal[0]), Math.abs(car[1] - goal[1])) * 1.35 + 110);
  const center = (min: number, max: number, mid: number) => {
    const low = min + span / 2, high = max - span / 2;
    return low > high ? (min + max) / 2 : Math.max(low, Math.min(high, mid));
  };
  return { span, x: center(bounds.minX, bounds.maxX, (car[0] + goal[0]) / 2), z: center(bounds.minZ, bounds.maxZ, (car[1] + goal[1]) / 2) };
}

type Project = (n: number) => number;

function drawWater(ctx: CanvasRenderingContext2D, water: WaterPolygon[], x: Project, z: Project) {
  ctx.fillStyle = "#93c3d4";
  for (const { outer, holes } of water) {
    ctx.beginPath();
    for (const ring of [outer, ...holes]) ring.forEach(([a, b], i) => i ? ctx.lineTo(x(a), z(b)) : ctx.moveTo(x(a), z(b)));
    ctx.fill("evenodd");
  }
}

function drawStreets(ctx: CanvasRenderingContext2D, graph: Graph, x: Project, z: Project, width: number, height: number,
  lineWidth: number, labels: number) {
  ctx.strokeStyle = "#a0b7ae"; ctx.lineCap = "round"; ctx.lineWidth = lineWidth;
  ctx.beginPath();
  const longest = new Map<string, { length: number; x: number; z: number; angle: number }>();
  for (const e of graph.edges) {
    if (!e.enabled || !graph.component.has(e.a) || !graph.component.has(e.b)) continue;
    const ax = x(e.p[0]), az = z(e.p[1]), bx = x(e.q[0]), bz = z(e.q[1]);
    ctx.moveTo(ax, az); ctx.lineTo(bx, bz);
    const mx = (ax + bx) / 2, mz = (az + bz) / 2;
    if (labels && e.name !== "Unnamed street" && mx > 0 && mx < width && mz > 0 && mz < height && e.length > (longest.get(e.name)?.length ?? 0))
      longest.set(e.name, { length: e.length, x: mx, z: mz, angle: Math.atan2(bz - az, bx - ax) });
  }
  ctx.stroke();
  // Street names along their longest visible stretch, skipping ones that would collide.
  ctx.font = "600 10px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineJoin = "round"; ctx.lineWidth = 3; ctx.strokeStyle = "#f4f6ef"; ctx.fillStyle = "#2c4a46";
  const placed: { x: number; z: number; radius: number }[] = [];
  for (const [name, label] of [...longest].sort((a, b) => b[1].length - a[1].length)) {
    if (placed.length >= labels) break;
    const radius = ctx.measureText(name).width / 2;
    if (label.x - radius < 2 || label.x + radius > width - 2 || label.z < 8 || label.z > height - 8 ||
        placed.some(o => Math.hypot(o.x - label.x, o.z - label.z) < (o.radius + radius) * .8 + 8)) continue;
    placed.push({ x: label.x, z: label.z, radius });
    ctx.save(); ctx.translate(label.x, label.z);
    ctx.rotate(label.angle > Math.PI / 2 ? label.angle - Math.PI : label.angle < -Math.PI / 2 ? label.angle + Math.PI : label.angle);
    ctx.strokeText(name, 0, 0); ctx.fillText(name, 0, 0); ctx.restore();
  }
}

/** What the full map looks at: a zoom over the fitted city and the map point in the middle. */
export type MapView = { zoom: number; x: number; z: number };
export const MAX_MAP_ZOOM = 24;
export const boundsView = (b: Bounds): MapView => ({ zoom: 1, x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 });
export const fullView = (graph: Graph) => boundsView(extent(graph));
export const fitScale = (b: Bounds, width: number, height: number) =>
  Math.min((width - 40) / (b.maxX - b.minX), (height - 40) / (b.maxZ - b.minZ));
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

/** Zooms about the canvas pixel (px, pz), then drags the map by (dx, dz) pixels. */
export function moveView(graph: Graph, width: number, height: number, view: MapView, factor: number,
  px?: number, pz?: number, dx?: number, dz?: number): MapView {
  return moveBounds(extent(graph), width, height, view, factor, px, pz, dx, dz);
}

export function moveBounds(bounds: Bounds, width: number, height: number, view: MapView, factor: number,
  px = width / 2, pz = height / 2, dx = 0, dz = 0): MapView {
  if (factor === 0) return boundsView(bounds);
  const fit = fitScale(bounds, width, height);
  const zoom = clamp(view.zoom * factor, 1, MAX_MAP_ZOOM);
  // The map point under (px, pz) stays under it while the scale changes.
  const shift = 1 / (fit * view.zoom) - 1 / (fit * zoom);
  return { zoom,
    x: clamp(view.x + (px - width / 2) * shift - dx / (fit * zoom), bounds.minX, bounds.maxX),
    z: clamp(view.z + (pz - height / 2) * shift - dz / (fit * zoom), bounds.minZ, bounds.maxZ) };
}

/** Draws the city as seen by `view`. Returns how to turn canvas pixels back into map points. */
export function drawPickerMap(ctx: CanvasRenderingContext2D, width: number, height: number, graph: Graph,
  water: WaterPolygon[], start: string, end: string, car: { x: number; z: number; heading: number } | null,
  view: MapView = fullView(graph)) {
  const scale = fitScale(extent(graph), width, height) * view.zoom;
  const x = (n: number) => width / 2 + (n - view.x) * scale;
  const z = (n: number) => height / 2 + (n - view.z) * scale;
  ctx.clearRect(0, 0, width, height);
  drawWater(ctx, water, x, z);
  drawStreets(ctx, graph, x, z, width, height, Math.max(1.5, Math.min(12, scale * 8)), Math.round(width * height / 22000));
  if (car) {
    ctx.save(); ctx.translate(x(car.x), z(car.z)); ctx.rotate(-car.heading);
    ctx.fillStyle = "#dc4e2f"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, 9); ctx.lineTo(-6, -6); ctx.lineTo(6, -6); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
  }
  for (const [id, label, color] of [[start, "A", "#294f44"], [end, "B", "#b97400"]]) {
    const [a, b] = graph.nodes.get(id)!;
    ctx.beginPath(); ctx.arc(x(a), z(b), 12, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = "#fff"; ctx.font = "800 12px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(label, x(a), z(b) + .5);
  }
  return (px: number, pz: number): Point => [(px - width / 2) / scale + view.x, (pz - height / 2) / scale + view.z];
}

const REGION_SPAN = 6000;

/** Out of town the map follows the car: roads nearby, town names, and a pointer back to the destination. */
export function drawRegionMap(canvas: HTMLCanvasElement, graph: Graph, places: [string, number, number, number][], car: Car, goal: Point) {
  const ctx = canvas.getContext("2d"); if (!ctx) return;
  const width = canvas.width, height = canvas.height, scale = Math.min(width, height) / REGION_SPAN;
  const x = (n: number) => width / 2 + (n - car.x) * scale;
  const z = (n: number) => height / 2 + (n - car.z) * scale;
  const reachX = width / 2 / scale + 500, reachZ = height / 2 / scale + 500;
  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = "round";
  for (const motorway of [false, true]) {
    ctx.strokeStyle = motorway ? "#2f6fb0" : "#a0b7ae"; ctx.lineWidth = motorway ? 3 : 1.3;
    ctx.beginPath();
    for (const e of graph.edges) {
      if (!e.enabled || (e.kind === "motorway" || e.kind === "trunk") !== motorway ||
          Math.abs(e.p[0] - car.x) > reachX || Math.abs(e.p[1] - car.z) > reachZ) continue;
      ctx.moveTo(x(e.p[0]), z(e.p[1])); ctx.lineTo(x(e.q[0]), z(e.q[1]));
    }
    ctx.stroke();
  }
  ctx.font = "700 10px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineJoin = "round"; ctx.lineWidth = 3; ctx.strokeStyle = "#f4f6ef"; ctx.fillStyle = "#1d3532";
  const placed: [number, number][] = [];
  for (const [name, px, pz] of [...places].sort((a, b) => b[3] - a[3])) {
    const a = x(px), b = z(pz);
    if (a < 20 || a > width - 20 || b < 8 || b > height - 8 || placed.some(([c, d]) => Math.abs(a - c) < 50 && Math.abs(b - d) < 14)) continue;
    placed.push([a, b]); ctx.strokeText(name, a, b); ctx.fillText(name, a, b);
  }
  // The destination, pinned to the rim while it is off the map.
  const dx = x(goal[0]) - width / 2, dz = z(goal[1]) - height / 2;
  const fit = Math.min(1, (width / 2 - 10) / Math.abs(dx || 1), (height / 2 - 10) / Math.abs(dz || 1));
  ctx.beginPath(); ctx.arc(width / 2 + dx * fit, height / 2 + dz * fit, 7, 0, Math.PI * 2);
  ctx.fillStyle = "#d6920c"; ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();
  ctx.save(); ctx.translate(width / 2, height / 2); ctx.rotate(-car.heading);
  ctx.fillStyle = "#dc4e2f"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(0, 8); ctx.lineTo(-6, -6); ctx.lineTo(6, -6); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
}

export function drawMinimap(canvas: HTMLCanvasElement, graph: Graph, challenge: Challenge, car: Car, timeMs = 0, water: WaterPolygon[] = [], pois: NonNullable<Snapshot["pois"]> = []) {
  const ctx = canvas.getContext("2d"); if (!ctx) return;
  const width = canvas.width, height = canvas.height, size = Math.min(width, height);
  const p = graph.nodes.get(challenge.start)!, q = graph.nodes.get(targetNode(car, challenge))!;
  const view = minimapView(extent(graph), [car.x, car.z], q);
  const scale = (size - 32) / view.span;
  const x = (n: number) => width / 2 + (n - view.x) * scale;
  const z = (n: number) => height / 2 + (n - view.z) * scale;
  const visible = (a: number, b: number) => a > 0 && a < width && b > 0 && b < height;
  ctx.clearRect(0, 0, width, height);
  drawWater(ctx, water, x, z);
  drawStreets(ctx, graph, x, z, width, height, Math.max(1.3, Math.min(5, scale * 7)), view.span < 900 ? 7 : 0);
  const dot = (a: number, b: number, color: string, radius: number) => {
    ctx.beginPath(); ctx.arc(a, b, radius, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();
  };
  dot(x(p[0]), z(p[1]), "#365d58", 4);
  // The nearest few landmarks, keeping only one marker where several would overlap.
  const marks: [number, number][] = [];
  ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.font = "700 9px system-ui, sans-serif";
  const distance = (poi: (typeof pois)[number]) => Math.hypot(poi[1] - p[0], poi[2] - p[1]);
  for (const [kind, px, pz] of [...pois].sort((a, b) => distance(a) - distance(b))) {
    if (marks.length >= 10) break;
    const a = x(px), b = z(pz);
    if (!visible(a, b) || marks.some(([c, d]) => Math.hypot(a - c, b - d) < 26)) continue;
    marks.push([a, b]);
    ctx.fillStyle = kind === "museum" ? "#6b4c9a" : kind === "charging" ? "#12805a" : "#9a5b2c";
    ctx.beginPath(); ctx.roundRect(a - 5.5, b - 5.5, 11, 11, 3); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.fillText(kind === "museum" ? "M" : kind === "charging" ? "⚡" : "★", a, b + .5);
  }
  // Checkpoints still to visit, numbered in order. The last one is the finish.
  (challenge.checkpoints ?? []).slice(car.checkpoint + 1).forEach((stop, i) => {
    const [a, b] = graph.nodes.get(stop.node)!;
    dot(x(a), z(b), "#365d58", 7);
    ctx.fillStyle = "#fff"; ctx.fillText(String(car.checkpoint + i + 2), x(a), z(b) + .5);
  });
  // The destination dances: it hops, pulses and throws out rings.
  const beat = timeMs / 1000, gx = x(q[0]), gz = z(q[1]);
  if (timeMs) for (const offset of [0, .5]) {
    const wave = (beat * .9 + offset) % 1;
    ctx.beginPath(); ctx.arc(gx, gz, 7 + wave * 15, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(214,146,12,${1 - wave})`; ctx.lineWidth = 2; ctx.stroke();
  }
  dot(gx + (timeMs ? Math.sin(beat * 4) * 2 : 0), gz - (timeMs ? Math.abs(Math.sin(beat * 6)) * 6 : 0),
    "#d6920c", timeMs ? 6.5 + Math.sin(beat * 12) * 1.5 : 7);
  ctx.save(); ctx.translate(x(car.x), z(car.z)); ctx.rotate(-car.heading);
  ctx.fillStyle = "#dc4e2f"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(0, 7); ctx.lineTo(-5, -5); ctx.lineTo(5, -5); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
}
