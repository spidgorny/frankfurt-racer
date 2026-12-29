import * as THREE from "three";
import { Building } from "@/lib/buildings";
import { Corner, Shaped, faces, wallsUnder } from "@/lib/lod2";
import { Point } from "@/lib/model";
import { STYLE } from "./facadeShader";
import { roofFor, roofGeometry } from "./roofs";

const WALLS: Record<number, string[]> = {
  [STYLE.plaster]: ["#e8dfc8", "#d9b98a", "#e5cfa6", "#c9d2cc", "#d8a48a", "#e9e5da", "#b9c4ce", "#cfc3a8"],
  [STYLE.brick]: ["#a75d43", "#8f4a38", "#b97a55", "#c7a271"],
  [STYLE.sandstone]: ["#b0715c", "#c29478", "#cdb391", "#9d6a58"],
  [STYLE.glass]: ["#8fb0c4", "#7d9ea2", "#a9bccb", "#6f8496"],
  [STYLE.concrete]: ["#cfcdc4", "#b8bbb8", "#e0ded6", "#c6bcae"],
  [STYLE.blank]: ["#bcbab2", "#a9aca9", "#c8bfae"],
  [STYLE.church]: ["#b47762", "#c39a80", "#cbbba0"]
};
const PITCHED = ["#a5523c", "#8d4a3c", "#5d6468", "#b4664a", "#6e4b42"];
const FLAT = ["#8f918d", "#7e8385", "#a5a39a"];

function mappedColour(value?: string) {
  const text = value?.trim().toLowerCase().replace(/_/g, "");
  if (!text) return null;
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(text)) return new THREE.Color(text);
  return Object.hasOwn(THREE.Color.NAMES, text) ? new THREE.Color(text) : null;
}

export const hashOf = (id: string) => [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 0);

/** Picks a facade material from what the building is used for, varied by its id. */
export function facadeStyle(tags: Record<string, string>, height: number, hash: number) {
  const use = tags.building ?? tags["building:part"] ?? "yes", pick = (hash >>> 3) % 20;
  if (/^(church|cathedral|chapel|temple|synagogue)$/.test(use)) return STYLE.church;
  if (/^(garage|garages|shed|hut|roof|carport|industrial|warehouse|hangar|parking|bunker|transformer_tower)$/.test(use))
    return STYLE.blank;
  const work = /^(office|commercial|retail|public|school|university|college|hospital|civic|government|hotel|kindergarten)$/.test(use);
  if (height >= 40 || (work && height > 18 && pick < 12)) return STYLE.glass;
  const style = work ? (pick < 9 ? STYLE.concrete : pick < 15 ? STYLE.sandstone : STYLE.plaster)
    : pick < 10 ? STYLE.plaster : pick < 14 ? STYLE.brick : pick < 17 ? STYLE.sandstone : STYLE.concrete;
  const shop = use === "retail" || use === "commercial" || !!tags.shop || !!tags.amenity || (height > 9 && hash % 6 === 0);
  return shop ? style + STYLE.shop : style;
}

/** Collects triangles with their facade coordinates. */
function mesh() {
  const position: number[] = [], color: number[] = [], facade: number[] = [], style: number[] = [];
  const push = (points: number[][], paint: THREE.Color, coords: number[][], kind: number, seed: number) => {
    points.forEach((p, i) => {
      position.push(p[0], p[1], p[2]); color.push(paint.r, paint.g, paint.b);
      facade.push(...coords[i]); style.push(kind, seed);
    });
  };
  return {
    push,
    geometry() {
      const geometry = new THREE.BufferGeometry();
      for (const [name, data, size] of [["position", position, 3], ["color", color, 3], ["facade", facade, 4], ["style", style, 2]] as const)
        geometry.setAttribute(name, new THREE.Float32BufferAttribute(data, size));
      geometry.computeVertexNormals();
      return geometry;
    }
  };
}

const signedArea = (ring: Point[]) => ring.reduce((sum, [x, z], i) => {
  const [nx, nz] = ring[(i + 1) % ring.length];
  return sum + x * nz - nx * z;
}, 0) / 2;

/** Open ring wound so that walls face outwards (holes face into the hole). */
function wound(ring: Point[], positive: boolean) {
  const open = ring.slice(0, -1);
  return signedArea(open) > 0 === positive ? open : open.reverse();
}

export function buildingGeometry(b: Shaped | Building, poly: { outer: Point[]; holes: Point[][] }, roofs?: Corner[][]) {
  const hash = hashOf(b.id), seed = (hash % 997) / 997;
  const kind = facadeStyle(b.tags, b.height, hash), shades = WALLS[kind % STYLE.shop];
  const wall = new THREE.Color(shades[(hash >>> 8) % shades.length]);
  // Soften mapped paint so saturated tags sit with the rest of the city.
  const mapped = mappedColour(b.tags["building:colour"]), roofMapped = mappedColour(b.tags["roof:colour"]);
  if (mapped) wall.lerp(mapped, .75);
  const pitched = roofMapped ?? new THREE.Color(PITCHED[hash % PITCHED.length]);
  const flat = roofMapped ?? new THREE.Color(FLAT[hash % FLAT.length]);
  const out = mesh();

  const walls = (list: ReturnType<typeof faces>) => {
    for (const { a, b: end, baseA, baseB, u, length, top } of list) {
      const far = u + Math.hypot(end[0] - a[0], end[1] - a[1]), ground = b.minHeight;
      const points = [[a[0], baseA, a[1]], [end[0], baseB, end[1]], [end[0], end[2], end[1]], [a[0], a[2], a[1]]];
      const coords = [[u, baseA - ground], [far, baseB - ground], [far, end[2] - ground], [u, a[2] - ground]]
        .map(c => [...c, length, top - ground]);
      for (const corners of [[0, 2, 1], [0, 3, 2]])
        out.push(corners.map(i => points[i]), wall, corners.map(i => coords[i]), kind, seed);
    }
  };
  const roofTriangle = (points: number[][], paint?: THREE.Color) => {
    const [p, q, r] = points.map(v => new THREE.Vector3(...v));
    const n = q.sub(p).cross(r.sub(p));
    if (n.lengthSq() < 1e-10) return;
    const level = Math.abs(n.normalize().y) > .96;
    out.push(points, paint ?? (level ? flat : pitched), points.map(v => [v[0] + v[2], v[1], 0, 0]), level ? STYLE.flat : STYLE.tiles, seed);
  };
  const cap = (ring: Corner[], holes: Corner[][], up: boolean) => {
    const points = [ring, ...holes].flat(), flatRing = (r: Corner[]) => r.map(([x, z]) => new THREE.Vector2(x, z));
    for (const face of THREE.ShapeUtils.triangulateShape(flatRing(ring), holes.map(flatRing))) {
      const corners = face.map(i => [points[i][0], points[i][2], points[i][1]]);
      const [p, q, r] = corners;
      const facesUp = (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]) > 0;
      roofTriangle(facesUp === up ? corners : [p, r, q]);
    }
  };

  if (roofs) {
    walls(faces(wallsUnder(roofs)));
    for (const ring of roofs) cap(ring, [], true);
  } else {
    const roof = roofFor(b.tags, poly.outer, poly.holes.length, b.height - b.minHeight);
    const eave = b.height - (roof?.height ?? 0);
    const rings = [wound(poly.outer, true), ...poly.holes.map(hole => wound(hole, false))]
      .map(ring => ring.map(([x, z]): Corner => [x, z, eave]));
    walls(faces(rings.flatMap(ring => ring.map((a, i) =>
      ({ a, b: ring[(i + 1) % ring.length], baseA: b.minHeight, baseB: b.minHeight })))));
    if (b.minHeight > 0) cap(rings[0].map(([x, z]): Corner => [x, z, b.minHeight]),
      rings.slice(1).map(ring => ring.map(([x, z]): Corner => [x, z, b.minHeight])), false);
    if (!roof) cap(rings[0], rings.slice(1), true);
    else {
      const top = roofGeometry(poly.outer, eave, roof), p = top.getAttribute("position");
      for (let i = 0; i < p.count; i += 3)
        roofTriangle([i, i + 1, i + 2].map(j => [p.getX(j), p.getY(j), p.getZ(j)]));
      top.dispose();
    }
  }
  return { geometry: out.geometry(), wall, kind, seed };
}
