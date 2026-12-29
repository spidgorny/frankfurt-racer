import * as THREE from "three";
import { Point } from "@/lib/model";

type Vertex = [x: number, y: number, z: number];
export type Roof = { shape: "gabled" | "hipped" | "pyramidal" | "skillion" | "dome"; height: number };

const SHAPES: Record<string, Roof["shape"]> = {
  gabled: "gabled", "half-hipped": "hipped", hipped: "hipped", mansard: "hipped", gambrel: "gabled", round: "gabled",
  pyramidal: "pyramidal", skillion: "skillion", dome: "dome", onion: "dome"
};

// The long axis of the footprint, taken from its longest wall.
function frame(ring: Point[]) {
  let ux = 1, uz = 0, best = 0;
  ring.forEach(([x, z], i) => {
    const [nx, nz] = ring[(i + 1) % ring.length], length = Math.hypot(nx - x, nz - z);
    if (length > best) { best = length; ux = (nx - x) / length; uz = (nz - z) / length; }
  });
  const range = (values: number[]) => [Math.min(...values), Math.max(...values)];
  let [s0, s1] = range(ring.map(([x, z]) => x * ux + z * uz));
  let [t0, t1] = range(ring.map(([x, z]) => z * ux - x * uz));
  if (t1 - t0 > s1 - s0) {
    [ux, uz] = [-uz, ux];
    [s0, s1] = range(ring.map(([x, z]) => x * ux + z * uz));
    [t0, t1] = range(ring.map(([x, z]) => z * ux - x * uz));
  }
  return { ux, uz, s0, s1, t0, t1 };
}

/** Which mapped roof can be drawn on this footprint; anything irregular stays flat. */
export function roofFor(tags: Record<string, string>, outer: Point[], holes: number, height: number): Roof | null {
  const shape = SHAPES[tags["roof:shape"] ?? ""];
  if (!shape || holes || outer.length > 17) return null;
  const ring = outer.slice(0, -1), f = frame(ring);
  const area = Math.abs(ring.reduce((sum, [x, z], i) => {
    const [nx, nz] = ring[(i + 1) % ring.length];
    return sum + x * nz - nx * z;
  }, 0)) / 2;
  if (area < (f.s1 - f.s0) * (f.t1 - f.t0) * (shape === "dome" || shape === "pyramidal" ? .6 : .8)) return null;
  const mapped = parseFloat(tags["roof:height"]) || parseFloat(tags["roof:levels"]) * 3;
  const fallback = shape === "dome" ? (f.t1 - f.t0) / 2 : Math.min(4, (f.t1 - f.t0) * .35);
  return { shape, height: Math.max(.5, Math.min(mapped || fallback, height * .6)) };
}

export function roofGeometry(outer: Point[], base: number, roof: Roof) {
  const ring = outer.slice(0, -1), f = frame(ring), top = base + roof.height;
  const centre: Point = [ring.reduce((a, p) => a + p[0], 0) / ring.length, ring.reduce((a, p) => a + p[1], 0) / ring.length];
  const positions: number[] = [];
  // Roof faces point up or away from the middle of the building.
  const triangle = (a: Vertex, b: Vertex, c: Vertex) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (Math.hypot(...normal) < 1e-6) return;
    const out = normal[0] * ((a[0] + b[0] + c[0]) / 3 - centre[0]) + normal[2] * ((a[2] + b[2] + c[2]) / 3 - centre[1]);
    const facing = Math.abs(normal[1]) > 1e-4 ? normal[1] : out;
    positions.push(...a, ...(facing > 0 ? b : c), ...(facing > 0 ? c : b));
  };
  const band = (a: Vertex, b: Vertex, c: Vertex, d: Vertex) => { triangle(a, b, c); triangle(a, c, d); };
  const edges = ring.map((p, i) => [p, ring[(i + 1) % ring.length]] as const);
  if (roof.shape === "pyramidal" || roof.shape === "dome") {
    const profile = roof.shape === "dome" ? [0, .35, .65, 1] : [0, 1];
    const at = (p: Point, t: number): Vertex => {
      const shrink = roof.shape === "dome" ? Math.cos(t * Math.PI / 2) : 1 - t;
      const rise = roof.shape === "dome" ? Math.sin(t * Math.PI / 2) : t;
      return [centre[0] + (p[0] - centre[0]) * shrink, base + roof.height * rise, centre[1] + (p[1] - centre[1]) * shrink];
    };
    for (let i = 1; i < profile.length; i++)
      for (const [a, b] of edges) band(at(a, profile[i - 1]), at(b, profile[i - 1]), at(b, profile[i]), at(a, profile[i]));
  } else if (roof.shape === "skillion") {
    const height = ([x, z]: Point) => base + roof.height * (z * f.ux - x * f.uz - f.t0) / (f.t1 - f.t0 || 1);
    const low = (p: Point): Vertex => [p[0], base, p[1]], high = (p: Point): Vertex => [p[0], height(p), p[1]];
    for (const [a, b] of edges) band(low(a), low(b), high(b), high(a));
    for (const face of THREE.ShapeUtils.triangulateShape(ring.map(p => new THREE.Vector2(...p)), []))
      triangle(high(ring[face[0]]), high(ring[face[1]]), high(ring[face[2]]));
  } else {
    const t = (f.t0 + f.t1) / 2, half = (f.t1 - f.t0) / 2;
    const inset = roof.shape === "hipped" ? Math.min(half, (f.s1 - f.s0) / 2) : 0;
    const ridge = ([x, z]: Point): Vertex => {
      const s = Math.max(f.s0 + inset, Math.min(f.s1 - inset, x * f.ux + z * f.uz));
      return [s * f.ux - t * f.uz, top, s * f.uz + t * f.ux];
    };
    for (const [a, b] of edges) band([a[0], base, a[1]], [b[0], base, b[1]], ridge(b), ridge(a));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(positions.length / 3 * 2), 2));
  geometry.computeVertexNormals();
  return geometry;
}
