import * as THREE from "three";
import { Building, hitsBuilding } from "@/lib/buildings";
import { Edge, Graph, cellKey, project } from "@/lib/graph";
import { Point } from "@/lib/model";

export type Place = [kind: "business" | "museum" | "landmark", x: number, z: number, name: string];
export type FacadeSign = {
  kind: Place[0] | "tower"; text: string; building: string;
  x: number; y: number; z: number; nx: number; nz: number; width: number; height: number;
};

const STYLE = {
  business: { rows: [3.2, 4.3, 5.4], height: .8, background: "#f7f4ea", colour: "#22302d" },
  museum: { rows: [5.8, 7.2], height: 1.2, background: "#6f4a2c", colour: "#fff" },
  landmark: { rows: [5.8, 7.2], height: 1.2, background: "#8a3b2a", colour: "#fff" },
  tower: { rows: [0], height: 4, background: "#203c4a", colour: "#fff" }
};

// Mount a place name on the closest street-facing wall.
function mount(cells: Map<string, Building[]>, kind: FacadeSign["kind"], text: string, [x, z]: Point,
  placed: FacadeSign[], only?: Building): FacadeSign | null {
  const nearby = new Set<Building>(only ? [only] : []);
  if (!only) for (const dx of [-25, 25]) for (const dz of [-25, 25])
    for (const building of cells.get(cellKey(x + dx, z + dz)) ?? []) nearby.add(building);
  const walls: { building: Building; a: Point; ux: number; uz: number; length: number; along: number; distance: number }[] = [];
  for (const building of nearby) for (const { outer } of building.polygons) for (let i = 1; i < outer.length; i++) {
    const a = outer[i - 1], b = outer[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 3) continue;
    const ux = (b[0] - a[0]) / length, uz = (b[1] - a[1]) / length;
    const along = Math.max(0, Math.min(length, (x - a[0]) * ux + (z - a[1]) * uz));
    const distance = Math.hypot(x - a[0] - ux * along, z - a[1] - uz * along);
    if (only || distance < 25) walls.push({ building, a, ux, uz, length, along, distance });
  }
  walls.sort((p, q) => only ? q.length - p.length : p.distance - q.distance);
  const style = STYLE[kind], height = style.height;
  for (const wall of walls.slice(0, 12)) {
    const width = Math.min(wall.length - .4, kind === "tower" ? 30 : 7, Math.max(2, text.length * height * .5 + .6));
    const along = Math.max(width / 2 + .2, Math.min(wall.length - width / 2 - .2, wall.along));
    const px = wall.a[0] + wall.ux * along, pz = wall.a[1] + wall.uz * along;
    for (const side of [1, -1]) {
      const nx = -wall.uz * side, nz = wall.ux * side;
      const front: Point = [px + nx * .5, pz + nz * .5];
      const rows = kind === "tower" ? [wall.building.height * .86] : style.rows;
      for (const y of rows) {
        if (y + height / 2 > wall.building.height || y - height / 2 < wall.building.minHeight) continue;
        if ((cells.get(cellKey(...front)) ?? []).some(b => hitsBuilding(front, y - 1.2, b, 0))) continue;
        const sign = { kind, text, building: wall.building.id, x: px + nx * .14, y, z: pz + nz * .14, nx, nz, width, height };
        if (placed.some(o => Math.abs(o.y - y) < (o.height + height) / 2 && Math.hypot(o.x - sign.x, o.z - sign.z) < (o.width + width) / 2))
          continue;
        return sign;
      }
    }
  }
  return null;
}

export function facadeSigns(buildings: Building[], cells: Map<string, Building[]>, places: Place[]): FacadeSign[] {
  const signs: FacadeSign[] = [], buckets = new Map<string, FacadeSign[]>();
  const add = (kind: FacadeSign["kind"], text: string, point: Point, only?: Building) => {
    const bx = Math.floor(point[0] / 64), bz = Math.floor(point[1] / 64), near: FacadeSign[] = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) near.push(...buckets.get(`${bx + i},${bz + j}`) ?? []);
    const sign = mount(cells, kind, text, point, near, only);
    if (!sign) return;
    signs.push(sign);
    const key = `${bx},${bz}`, bucket = buckets.get(key);
    if (bucket) bucket.push(sign); else buckets.set(key, [sign]);
  };
  for (const building of buildings) {
    const name = building.tags.name;
    if (name && building.height >= 50) add("tower", name.slice(0, 40), building.polygons[0].outer[0], building);
  }
  // Museums and landmarks claim wall space first.
  for (const [kind, x, z, name] of [...places].sort((a, b) => Number(a[0] === "business") - Number(b[0] === "business")))
    add(kind, name, [x, z]);
  return signs;
}

const CHUNK = 120;
type Range = { attribute: THREE.BufferAttribute; start: number };

// One canvas atlas and one draw call per map chunk, built only near the car.
export function createFacades(scene: THREE.Object3D, signs: FacadeSign[]) {
  const chunks = new Map<string, { x: number; z: number; signs: FacadeSign[]; mesh?: THREE.Mesh; ids: string[] }>();
  for (const sign of signs) {
    const cx = Math.floor(sign.x / CHUNK), cz = Math.floor(sign.z / CHUNK), key = `${cx},${cz}`;
    const chunk = chunks.get(key) ?? { x: (cx + .5) * CHUNK, z: (cz + .5) * CHUNK, signs: [], ids: [] };
    chunk.signs.push(sign); chunks.set(key, chunk);
  }
  const ranges = new Map<string, Range[]>(), hidden = new Set<string>();
  const fill = ({ attribute, start }: Range, value: number) => {
    (attribute.array as Float32Array).fill(value, start, start + 4); attribute.needsUpdate = true;
  };
  const build = (list: FacadeSign[]) => {
    let left = 0, row = 0;
    const slots = list.map(sign => {
      const width = Math.min(2048, Math.round(64 * sign.width / sign.height));
      if (left + width > 2048) { left = 0; row++; }
      const slot = { left, top: row * 64, width };
      left += width;
      return slot;
    });
    const canvas = document.createElement("canvas"); canvas.width = 2048; canvas.height = (row + 1) * 64;
    const context = canvas.getContext("2d")!;
    context.textAlign = "center"; context.textBaseline = "middle";
    const position: number[] = [], uv: number[] = [], index: number[] = [];
    list.forEach((sign, i) => {
      const { left, top, width } = slots[i], style = STYLE[sign.kind];
      context.fillStyle = style.background; context.fillRect(left, top, width, 64);
      context.fillStyle = style.colour; context.font = "700 38px system-ui, sans-serif";
      context.fillText(sign.text, left + width / 2, top + 34, width - 16);
      // Right-hand direction for someone facing the wall.
      const rx = sign.nz * sign.width / 2, rz = -sign.nx * sign.width / 2, h = sign.height / 2;
      position.push(sign.x - rx, sign.y - h, sign.z - rz, sign.x + rx, sign.y - h, sign.z + rz,
        sign.x + rx, sign.y + h, sign.z + rz, sign.x - rx, sign.y + h, sign.z - rz);
      const u0 = left / 2048, u1 = (left + width) / 2048, v0 = 1 - (top + 64) / canvas.height, v1 = 1 - top / canvas.height;
      uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
      index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    const flags = new THREE.BufferAttribute(new Float32Array(list.length * 4), 1);
    geometry.setAttribute("hidden", flags); geometry.setIndex(index);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 4;
    const material = new THREE.MeshBasicMaterial({ map: texture, toneMapped: false });
    material.onBeforeCompile = shader => {
      shader.vertexShader = `attribute float hidden;\nvarying float vHidden;\n${shader.vertexShader}`
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvHidden = hidden;");
      shader.fragmentShader = `varying float vHidden;\n${shader.fragmentShader}`
        .replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\nif (vHidden > .5) discard;");
    };
    list.forEach((sign, i) => {
      const range = { attribute: flags, start: i * 4 }, owned = ranges.get(sign.building) ?? [];
      owned.push(range); ranges.set(sign.building, owned);
      if (hidden.has(sign.building)) fill(range, 1);
    });
    return new THREE.Mesh(geometry, material);
  };
  const drop = (chunk: { mesh?: THREE.Mesh; signs: FacadeSign[] }) => {
    const mesh = chunk.mesh;
    if (!mesh) return;
    const flags = mesh.geometry.getAttribute("hidden");
    for (const { building } of chunk.signs)
      ranges.set(building, (ranges.get(building) ?? []).filter(range => range.attribute !== flags));
    scene.remove(mesh); mesh.geometry.dispose();
    const material = mesh.material as THREE.MeshBasicMaterial;
    material.map!.dispose(); material.dispose(); chunk.mesh = undefined;
  };
  return {
    setHidden(building: string, value: number) {
      if (value) hidden.add(building); else hidden.delete(building);
      ranges.get(building)?.forEach(range => fill(range, value));
    },
    update(x: number, z: number) {
      for (const chunk of chunks.values()) {
        const distance = Math.hypot(chunk.x - x, chunk.z - z);
        if (distance < 220 && !chunk.mesh) { chunk.mesh = build(chunk.signs); scene.add(chunk.mesh); }
        else if (distance > 300) drop(chunk);
      }
    },
    dispose() { chunks.forEach(drop); }
  };
}

// Sections deep enough to fit a ceiling above the car.
export const roofedEdges = (roads: Edge[]) => roads.filter(e => e.tunnel && Math.max(e.y, e.y2) < -3);

export function createTunnels(scene: THREE.Scene, roads: Edge[]) {
  const roofed = roofedEdges(roads), textures: THREE.Texture[] = [];
  const box = new THREE.BoxGeometry(1, 1, 1), dummy = new THREE.Object3D();
  const roofMaterial = new THREE.MeshStandardMaterial({ color: "#8d9c8c", roughness: .95, transparent: true, depthWrite: false });
  const roof = new THREE.InstancedMesh(box, roofMaterial, roofed.length);
  const lamps: Point[] = [], lampHeights: number[] = [], ends = new Map<string, { edge: Edge; start: boolean }[]>();
  roofed.forEach((edge, i) => {
    dummy.position.set((edge.p[0] + edge.q[0]) / 2, -.16, (edge.p[1] + edge.q[1]) / 2);
    dummy.rotation.set(0, Math.atan2(edge.q[0] - edge.p[0], edge.q[1] - edge.p[1]), 0);
    dummy.scale.set(edge.width + 2, .2, edge.length); dummy.updateMatrix(); roof.setMatrixAt(i, dummy.matrix);
    for (let d = 4; d < edge.length; d += 9) {
      const t = d / edge.length;
      lamps.push([edge.p[0] + (edge.q[0] - edge.p[0]) * t, edge.p[1] + (edge.q[1] - edge.p[1]) * t]);
      lampHeights.push(edge.y + (edge.y2 - edge.y) * t + 3.3);
    }
    for (const [id, start] of [[edge.a, true], [edge.b, false]] as const)
      ends.set(id, [...ends.get(id) ?? [], { edge, start }]);
  });
  const lampMesh = new THREE.InstancedMesh(box, new THREE.MeshBasicMaterial({ color: "#ffd66b" }), lamps.length);
  lamps.forEach(([x, z], i) => {
    dummy.position.set(x, lampHeights[i], z); dummy.rotation.set(0, 0, 0);
    dummy.scale.set(.6, .15, .6); dummy.updateMatrix(); lampMesh.setMatrixAt(i, dummy.matrix);
  });
  scene.add(roof, lampMesh);
  const frame = new THREE.MeshStandardMaterial({ color: "#59625f", roughness: .9 });
  for (const list of ends.values()) {
    if (list.length !== 1) continue;
    const { edge, start } = list[0], [x, z] = start ? edge.p : edge.q, y = start ? edge.y : edge.y2;
    const portal = new THREE.Group(); portal.position.set(x, y, z);
    // Face out of the tunnel.
    const sign = start ? -1 : 1;
    portal.rotation.y = Math.atan2((edge.q[0] - edge.p[0]) * sign, (edge.q[1] - edge.p[1]) * sign);
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(box, frame); post.scale.set(.7, -y, .7);
      post.position.set(side * (edge.width / 2 + 1), -y / 2, 0); portal.add(post);
    }
    const lintel = new THREE.Mesh(box, frame); lintel.scale.set(edge.width + 2.7, 1.1, .7);
    lintel.position.set(0, -y - .4, 0); portal.add(lintel);
    const canvas = document.createElement("canvas"); canvas.width = 512; canvas.height = 64;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#1d4f8f"; context.fillRect(0, 0, 512, 64);
    context.fillStyle = "#fff"; context.font = "700 40px system-ui, sans-serif";
    context.textAlign = "center"; context.textBaseline = "middle";
    context.fillText(edge.name === "Unnamed street" ? "Tunnel" : edge.name, 256, 34, 496);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; textures.push(texture);
    const board = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(8, edge.width), Math.min(8, edge.width) / 8),
      new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
    board.position.set(0, -y - .4, .36); portal.add(board);
    scene.add(portal);
  }
  return {
    // See through the ceiling while driving underneath it.
    update(x: number, y: number, z: number) {
      const inside = y < -1.5 && roofed.some(edge => project([x, z], edge).distance <= edge.width / 2 + 1);
      roofMaterial.opacity = inside ? .16 : 1;
    },
    dispose() { textures.forEach(t => t.dispose()); }
  };
}

export function createTramTracks(scene: THREE.Object3D, graph: Graph, lines: Point[][]) {
  const pieces: [THREE.Vector3, THREE.Vector3][] = [];
  const elevated = ([x, z]: Point) => {
    let height: number | null = null, best = Infinity;
    for (const edge of graph.cells.get(cellKey(x, z)) ?? []) {
      if (!edge.enabled) continue;
      const found = project([x, z], edge);
      if (found.distance < edge.width / 2 + 3 && found.distance < best) { best = found.distance; height = found.y; }
    }
    // Rail-only bridges aren't modelled; leave a gap over the river.
    return height ?? (graph.inWater([x, z]) ? null : 0);
  };
  for (const line of lines) for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) continue;
    const dx = (b[0] - a[0]) / length, dz = (b[1] - a[1]) / length, count = Math.ceil(length / 6);
    for (let j = 0; j < count; j++) {
      const ends = [j / count, (j + 1) / count].map(t => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as Point);
      const heights = ends.map(elevated);
      if (heights[0] === null || heights[1] === null) continue;
      for (const side of [-.72, .72]) {
        const [p, q] = ends.map(([x, z], k) => new THREE.Vector3(x - dz * side, heights[k]! + .09, z + dx * side));
        pieces.push([p, q]);
      }
    }
  }
  const rails = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: "#3b4548" }), pieces.length);
  const dummy = new THREE.Object3D(), forward = new THREE.Vector3(0, 0, 1);
  pieces.forEach(([p, q], i) => {
    const direction = q.clone().sub(p), length = direction.length();
    dummy.position.copy(p).add(q).multiplyScalar(.5);
    dummy.quaternion.setFromUnitVectors(forward, direction.normalize());
    dummy.scale.set(.13, .03, length); dummy.updateMatrix(); rails.setMatrixAt(i, dummy.matrix);
  });
  scene.add(rails);
}
