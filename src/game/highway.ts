import * as THREE from "three";
import { Edge, cellKey, project } from "@/lib/graph";
import { Point } from "@/lib/model";
import { Rect, RoadSign, World, inRect, roadSigns } from "@/lib/region";
import { WATER_LEVEL } from "./structures";
import { polygonShape } from "./buildingLayer";
import { texturize } from "./surfaces";

const pointInRing = ([x, z]: Point, ring: Point[]) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    if ((ring[i][1] > z) !== (ring[j][1] > z) && x < ring[i][0] + (z - ring[i][1]) / (ring[j][1] - ring[i][1]) * (ring[j][0] - ring[i][0]))
      inside = !inside;
  return inside;
};

const SIZE = 500, BUILD_WITHIN = 1100, DROP_BEYOND = 1600;
const key = (x: number, z: number) => `${Math.floor(x / SIZE)},${Math.floor(z / SIZE)}`;
const fast = (kind: string) => /^(motorway|trunk)/.test(kind);

type Forest = { ring: Point[]; box: Rect };

function signTexture(sign: RoadSign) {
  const canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
  const local = sign.kind === "local";
  const rows = sign.lines.length + (sign.title ? 1 : 0);
  const font = "700 52px system-ui, sans-serif";
  context.font = font;
  const text = (line: RoadSign["lines"][number]) => `${line.text}${line.km ? `  ${line.km}` : ""}`;
  const width = Math.max(sign.title ? context.measureText(sign.title).width : 0,
    ...sign.lines.map(line => context.measureText(text(line)).width + 90)) + 60;
  canvas.width = Math.min(1024, Math.ceil(width)); canvas.height = rows * 70 + 28;
  context.fillStyle = local ? "#f6c500" : "#005a9e"; context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = local ? "#111" : "#fff"; context.lineWidth = 6;
  context.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);
  context.fillStyle = local ? "#111" : "#fff"; context.textBaseline = "middle"; context.font = font;
  let y = 50;
  if (sign.title) {
    context.textAlign = "center"; context.fillText(sign.title, canvas.width / 2, y, canvas.width - 40);
    context.fillRect(20, y + 33, canvas.width - 40, 3); y += 70;
  }
  for (const line of sign.lines) {
    const rightward = line.arrow === "→" || line.arrow === "↗";
    context.textAlign = "left";
    context.fillText(text(line), rightward ? 30 : 110, y, canvas.width - 140);
    context.fillText(line.arrow, rightward ? canvas.width - 80 : 36, y);
    y += 70;
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 4;
  return { texture, aspect: canvas.width / canvas.height, rows };
}

/** Roads, landscape and direction signs between the cities, built in chunks around the car. */
export function createHighway(scene: THREE.Scene, world: World, home: Rect) {
  const { graph, region } = world;
  const edges = new Map<string, Edge[]>(), signs = new Map<string, RoadSign[]>(), forests = new Map<string, Forest[]>();
  const push = <T,>(map: Map<string, T[]>, at: string, value: T) => {
    const list = map.get(at);
    if (list) list.push(value); else map.set(at, [value]);
  };
  const outside = (p: Point) => !inRect(p, home);
  for (const edge of graph.edges) {
    if (!edge.enabled || !graph.component.has(edge.a)) continue;
    const mid: Point = [(edge.p[0] + edge.q[0]) / 2, (edge.p[1] + edge.q[1]) / 2];
    if (outside(mid)) push(edges, key(...mid), edge);
  }
  for (const sign of world.signs ?? roadSigns(world)) if (outside(sign.point)) push(signs, key(...sign.point), sign);
  for (const ring of region.forests) {
    if (ring.length < 4) continue;
    const xs = ring.map(p => p[0]), zs = ring.map(p => p[1]);
    const box = { id: "", minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
    for (let x = Math.floor(box.minX / SIZE); x <= Math.floor(box.maxX / SIZE); x++)
      for (let z = Math.floor(box.minZ / SIZE); z <= Math.floor(box.maxZ / SIZE); z++) push(forests, `${x},${z}`, { ring, box });
  }

  const lambert = (color: string, side: THREE.Side = THREE.FrontSide) => new THREE.MeshStandardMaterial({ color, roughness: .9, side });
  const tarmac = (color: string) => texturize(new THREE.MeshBasicMaterial({ color }), "asphalt");
  const materials = {
    shoulder: texturize(lambert("#b9bdb2"), "gravel"), asphalt: tarmac("#687a7b"), motorway: tarmac("#596568"),
    paint: new THREE.MeshBasicMaterial({ color: "#eef0e6" }), rail: lambert("#c9d0d4"),
    grass: texturize(lambert("#8cb078"), "grass"), deck: lambert("#a7a399", THREE.DoubleSide),
    earth: texturize(lambert("#8aa878", THREE.DoubleSide), "grass"),
    trunk: lambert("#7b5f46"), crown: lambert("#4f7d52"), post: lambert("#78858a"),
    water: new THREE.MeshStandardMaterial({ color: "#4f8ba3", roughness: .35, metalness: .1 })
  };
  const ribbon = new THREE.BoxGeometry(1, 1, 1, 1, 1, 8), box = new THREE.BoxGeometry(1, 1, 1);
  const disc = new THREE.CylinderGeometry(1, 1, .08, 10);
  const cone = new THREE.ConeGeometry(1, 1, 7), stem = new THREE.CylinderGeometry(.18, .24, 1, 5);
  const shared = new Set<THREE.BufferGeometry>([ribbon, box, disc, cone, stem]);

  for (const { outer, holes } of region.water) {
    if (!outer.some(outside)) continue;
    const mesh = new THREE.Mesh(new THREE.ShapeGeometry(polygonShape(outer, holes)), materials.water);
    mesh.rotation.x = -Math.PI / 2; mesh.position.y = WATER_LEVEL - .08; scene.add(mesh);
  }

  const nearbyRoads = (p: Point) => graph.cells.get(cellKey(...p)) ?? [];
  const onOtherRoad = (p: Point, own: Edge, y: number, margin: number) => nearbyRoads(p).some(e => {
    if (e.id === own.id || !e.enabled) return false;
    const found = project(p, e);
    return found.distance < e.width / 2 + margin && Math.abs(found.y - y) < 2;
  });

  function build(at: string) {
    const [cx, cz] = at.split(",").map(Number), group = new THREE.Group();
    const roads = edges.get(at) ?? [];
    const instances = new Map<string, { material: THREE.Material; geometry: THREE.BufferGeometry; matrices: THREE.Matrix4[] }>();
    const put = (material: THREE.Material, geometry: THREE.BufferGeometry, matrix: THREE.Matrix4) => {
      const id = `${material.uuid}/${geometry.uuid}`;
      const entry = instances.get(id) ?? { material, geometry, matrices: [] };
      entry.matrices.push(matrix); instances.set(id, entry);
    };
    // A box laid along a stretch of road, `side` metres to its right.
    const strip = (material: THREE.Material, e: Edge, from: number, to: number, side: number, width: number, height: number, lift: number) => {
      const at = (t: number) => {
        const dx = (e.q[0] - e.p[0]) / e.length, dz = (e.q[1] - e.p[1]) / e.length;
        return new THREE.Vector3(e.p[0] + (e.q[0] - e.p[0]) * t - dz * side, e.y + (e.y2 - e.y) * t + lift,
          e.p[1] + (e.q[1] - e.p[1]) * t + dx * side);
      };
      const a = at(from), b = at(to), direction = b.clone().sub(a), length = direction.length();
      put(material, ribbon, new THREE.Matrix4().compose(a.add(b).multiplyScalar(.5),
        new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction.normalize()),
        new THREE.Vector3(width, height, length + .15)));
    };
    const deck: number[] = [], earth: number[] = [];
    const quad = (target: number[], a: number[], b: number[], c: number[], d: number[]) => target.push(...a, ...b, ...c, ...a, ...c, ...d);

    for (const e of roads) {
      const highway = fast(e.kind);
      strip(materials.shoulder, e, 0, 1, 0, e.width + (highway ? 1.8 : 1.4), .1, -.08);
      strip(highway ? materials.motorway : materials.asphalt, e, 0, 1, 0, e.width, .1, .02);
      for (const [p, y] of [[e.p, e.y], [e.q, e.y2]] as const) put(highway ? materials.motorway : materials.asphalt, disc,
        new THREE.Matrix4().compose(new THREE.Vector3(p[0], y + .024, p[1]), new THREE.Quaternion(),
          new THREE.Vector3(e.width / 2, 1, e.width / 2)));
      const dashes = (side: number, length: number, gap: number) => {
        for (let d = 0; d < e.length; d += length + gap)
          strip(materials.paint, e, d / e.length, Math.min(1, (d + length) / e.length), side, .16, .02, .085);
      };
      if (highway) {
        for (const side of [-e.width / 2 + .7, e.width / 2 - .7]) strip(materials.paint, e, 0, 1, side, .2, .02, .084);
        const lanes = Math.max(1, Math.round((e.width - 3) / 3.75));
        for (let i = 1; i < lanes; i++) dashes(-e.width / 2 + 1.5 + i * (e.width - 3) / lanes, 5, 7);
      } else if (e.width > 6 && !e.kind.endsWith("_link")) dashes(0, 3, 6);
      const dx = (e.q[0] - e.p[0]) / e.length, dz = (e.q[1] - e.p[1]) / e.length;
      const pieces = Math.max(1, Math.ceil(e.length / 8)), offset = e.width / 2 + .9;
      for (let i = 0; i < pieces; i++) {
        const t0 = i / pieces, t1 = (i + 1) / pieces;
        const y0 = e.y + (e.y2 - e.y) * t0, y1 = e.y + (e.y2 - e.y) * t1;
        const raised = Math.max(y0, y1) > .25;
        for (const side of [-offset, offset]) {
          const corner = (t: number, extra = 0): Point => [e.p[0] + (e.q[0] - e.p[0]) * t - dz * (side + Math.sign(side) * extra),
            e.p[1] + (e.q[1] - e.p[1]) * t + dx * (side + Math.sign(side) * extra)];
          const mid = corner((t0 + t1) / 2);
          if (onOtherRoad(mid, e, (y0 + y1) / 2, .4)) continue;
          const a = corner(t0), b = corner(t1);
          if (highway || e.kind.endsWith("_link") || (raised && e.bridge)) {
            strip(materials.rail, e, t0, t1, side, .14, .3, .75);
            strip(materials.post, e, (t0 + t1) / 2 - .06 / e.length, (t0 + t1) / 2 + .06 / e.length, side, .12, .7, .35);
          }
          if (!raised) continue;
          if (e.bridge) quad(deck, [a[0], y0, a[1]], [b[0], y1, b[1]], [b[0], y1 - 1.1, b[1]], [a[0], y0 - 1.1, a[1]]);
          else {
            const c = corner(t1, y1 * 1.6), d = corner(t0, y0 * 1.6);
            quad(earth, [a[0], y0, a[1]], [b[0], y1, b[1]], [c[0], -.15, c[1]], [d[0], -.15, d[1]]);
          }
        }
        if (raised && e.bridge) {
          const half = e.width / 2 + .9;
          const under = (t: number, side: number, y: number) =>
            [e.p[0] + (e.q[0] - e.p[0]) * t - dz * side, y - 1.1, e.p[1] + (e.q[1] - e.p[1]) * t + dx * side];
          quad(deck, under(t0, -half, y0), under(t1, -half, y1), under(t1, half, y1), under(t0, half, y0));
        }
      }
      // Piers under overpasses, never standing on the carriageway below.
      if (e.bridge) for (let d = Math.min(12, e.length / 2); d < e.length; d += 24) {
        const t = d / e.length, y = e.y + (e.y2 - e.y) * t;
        const p: Point = [e.p[0] + (e.q[0] - e.p[0]) * t, e.p[1] + (e.q[1] - e.p[1]) * t];
        const wet = graph.inWater(p), base = wet ? WATER_LEVEL : 0;
        if (y - base < 3 || nearbyRoads(p).some(o => o.enabled && o.id !== e.id && Math.max(o.y, o.y2) < y - 2 &&
          project(p, o).distance < o.width / 2 + 1.5)) continue;
        put(materials.deck, box, new THREE.Matrix4().compose(new THREE.Vector3(p[0], (y - 1.1 + base) / 2, p[1]),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(dx, dz)),
          new THREE.Vector3(Math.min(6, e.width * .6), y - 1.1 - base, 1.4)));
      }
    }

    const found = forests.get(at) ?? [];
    let seed = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) >>> 0;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; found.length && i < SIZE / 22; i++) for (let j = 0; j < SIZE / 22; j++) {
      const p: Point = [cx * SIZE + (i + random() * .8) * 22, cz * SIZE + (j + random() * .8) * 22];
      const height = 6 + random() * 6;
      if (!outside(p) || !found.some(f => inRect(p, f.box) && pointInRing(p, f.ring)) ||
        nearbyRoads(p).some(e => project(p, e).distance < e.width / 2 + 5) || graph.inWater(p)) continue;
      put(materials.trunk, stem, new THREE.Matrix4().compose(new THREE.Vector3(p[0], height * .15, p[1]), new THREE.Quaternion(),
        new THREE.Vector3(1, height * .3, 1)));
      put(materials.crown, cone, new THREE.Matrix4().compose(new THREE.Vector3(p[0], height * .62, p[1]), new THREE.Quaternion(),
        new THREE.Vector3(height * .28, height * .75, height * .28)));
    }

    // Grass in small squares so it can bend over hills, leaving room for water, cuttings and the home city.
    const trenches = roads.some(e => Math.min(e.y, e.y2) < -.1);
    const lawn: number[] = [], step = SIZE / 20;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) {
      const x0 = cx * SIZE + i * step, z0 = cz * SIZE + j * step, x1 = x0 + step, z1 = z0 + step;
      const centre: Point = [x0 + step / 2, z0 + step / 2];
      if ([[x0, z0], [x1, z0], [x1, z1], [x0, z1]].every(p => !outside(p as Point))) continue;
      if (graph.inWater(centre) || (trenches && nearbyRoads(centre).some(e => Math.min(e.y, e.y2) < -.1 && project(centre, e).distance < e.width / 2 + step * .7))) continue;
      quad(lawn, [x0, -.16, z0], [x0, -.16, z1], [x1, -.16, z1], [x1, -.16, z0]);
    }

    for (const [positions, material] of [[deck, materials.deck], [earth, materials.earth], [lawn, materials.grass]] as const) {
      if (!positions.length) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.computeVertexNormals();
      group.add(new THREE.Mesh(geometry, material));
    }
    for (const { material, geometry, matrices } of instances.values()) {
      const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
      matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
      mesh.computeBoundingSphere(); group.add(mesh);
    }

    for (const sign of signs.get(at) ?? []) {
      const { texture, aspect, rows } = signTexture(sign);
      const board = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
      const back = new THREE.Mesh(board.geometry, materials.post);
      const holder = new THREE.Group();
      holder.position.set(sign.point[0], sign.y, sign.point[1]);
      holder.rotation.y = sign.heading;
      const post = (x: number, height: number) => {
        const mesh = new THREE.Mesh(box, materials.post);
        mesh.scale.set(.25, height, .25); mesh.position.set(x, height / 2, 0); holder.add(mesh);
      };
      // Seen from the driver, who looks along the holder's +z: their right is -x.
      const overhead = sign.kind !== "local";
      const height = rows * (overhead ? .8 : .55), wide = Math.min(overhead ? 11 : 7, height * aspect);
      const bottom = overhead ? 5.2 : 2.4, half = sign.width / 2 + 1;
      const x = overhead ? (sign.kind === "exit" ? -Math.max(0, half - wide / 2) : 0) : -(half + wide / 2 - .6);
      if (overhead) {
        post(half, bottom + height); post(-half, bottom + height);
        const beam = new THREE.Mesh(box, materials.post);
        beam.scale.set(half * 2, .3, .2); beam.position.set(0, bottom - .1, 0); holder.add(beam);
      } else post(x, bottom);
      board.scale.set(wide, height, 1); board.position.set(x, bottom + height / 2, -.16); board.rotation.y = Math.PI;
      back.scale.copy(board.scale); back.position.set(x, bottom + height / 2, -.14);
      holder.add(board, back); group.add(holder);
    }
    scene.add(group);
    return group;
  }

  const chunks = new Map<string, THREE.Group>();
  const drop = (at: string) => {
    const group = chunks.get(at)!;
    chunks.delete(at); scene.remove(group);
    group.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      if (o instanceof THREE.InstancedMesh) o.dispose();
      if (!shared.has(o.geometry)) o.geometry.dispose();
      const material = o.material as THREE.MeshBasicMaterial;
      if (material.map) { material.map.dispose(); material.dispose(); }
    });
  };
  const gap = (at: string, x: number, z: number) => {
    const [cx, cz] = at.split(",").map(Number);
    return Math.hypot(Math.max(cx * SIZE - x, 0, x - (cx + 1) * SIZE), Math.max(cz * SIZE - z, 0, z - (cz + 1) * SIZE));
  };
  return {
    update(x: number, z: number) {
      for (const at of chunks.keys()) if (gap(at, x, z) > DROP_BEYOND) drop(at);
      const missing: string[] = [];
      const reach = Math.ceil(BUILD_WITHIN / SIZE);
      for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) {
        const at = key(x + i * SIZE, z + j * SIZE);
        const [cx, cz] = at.split(",").map(Number);
        const covered = [[cx, cz], [cx + 1, cz + 1]].every(([a, b]) => !outside([a * SIZE, b * SIZE]));
        if (!chunks.has(at) && !covered && gap(at, x, z) < BUILD_WITHIN) missing.push(at);
      }
      missing.sort((a, b) => gap(a, x, z) - gap(b, x, z));
      // One chunk a frame, so streaming never stalls the drive.
      if (missing.length) chunks.set(missing[0], build(missing[0]));
    },
    dispose() {
      [...chunks.keys()].forEach(drop);
      shared.forEach(g => g.dispose());
      Object.values(materials).forEach(m => m.dispose());
    }
  };
}
