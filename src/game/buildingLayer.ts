import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { Building, occluders } from "@/lib/buildings";
import { Point } from "@/lib/model";
import { roofFor, roofGeometry } from "./roofs";

type Chunk = {
  near: THREE.BufferGeometry[]; far: THREE.BufferGeometry[]; center: THREE.Vector3;
  ids: string[]; meshes: THREE.Mesh[];
};
type Part = { chunk: Chunk; index: number };

const palette = ["#d9d4c2", "#d0d5d0", "#dec9b3", "#b8cbd1", "#d7c6bb", "#e4decb"];
const roofPalette = ["#a5644f", "#8d5a4c", "#6f7779", "#b0765a"];
function mappedColour(value?: string) {
  const text = value?.trim().toLowerCase().replace(/_/g, "");
  if (!text) return null;
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(text)) return new THREE.Color(text);
  return Object.hasOwn(THREE.Color.NAMES, text) ? new THREE.Color(text) : null;
}
export function polygonShape(outer: Point[], holes: Point[][]) {
  const shape = new THREE.Shape(outer.map(p => new THREE.Vector2(p[0], -p[1])));
  holes.forEach(ring => shape.holes.push(new THREE.Path(ring.map(p => new THREE.Vector2(p[0], -p[1])))));
  return shape;
}
function colored(geometry: THREE.BufferGeometry, color: THREE.Color) {
  const colors = new Float32Array(geometry.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) { colors[i] = color.r; colors[i + 1] = color.g; colors[i + 2] = color.b; }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

/** A city's buildings. `build` may be stepped a few milliseconds at a time so streaming doesn't stall a frame. */
export function createBuildings(scene: THREE.Object3D, { buildings, cells }: { buildings: Building[]; cells: Map<string, Building[]> }) {
  const chunks = new Map<string, Chunk>(), parts = new Map<string, Part[]>();
  const buildingMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .94, flatShading: true });
  // Buildings in the way are cut out of the merged chunks and redrawn as faint ghosts.
  buildingMaterial.onBeforeCompile = shader => {
    shader.vertexShader = `attribute float hidden;\nvarying float vHidden;\n${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvHidden = hidden;");
    shader.fragmentShader = `varying float vHidden;\n${shader.fragmentShader}`
      .replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\nif (vHidden > .5) discard;");
  };
  const ghostMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .94, flatShading: true,
    transparent: true, opacity: .14, depthWrite: false });
  const ranges = new Map<Chunk, [number, number][][]>();

  function* generate() {
    for (const b of buildings) {
      for (const poly of b.polygons) {
        const p = poly.outer[0], key = `${Math.floor(p[0] / 180)},${Math.floor(p[1] / 180)}`;
        const chunk = chunks.get(key) ?? { near: [], far: [], ids: [], meshes: [],
          center: new THREE.Vector3(Math.floor(p[0] / 180) * 180 + 90, 0, Math.floor(p[1] / 180) * 180 + 90) };
        const owned = parts.get(b.id) ?? [];
        owned.push({ chunk, index: chunk.ids.length }); parts.set(b.id, owned);
        chunk.ids.push(b.id);
        const hash = [...b.id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 0);
        const color = new THREE.Color(palette[hash % palette.length]);
        const mapped = mappedColour(b.tags["building:colour"]), roofColour = mappedColour(b.tags["roof:colour"]);
        // Soften mapped paint so saturated tags sit with the rest of the city.
        if (mapped) color.lerp(mapped, .7);
        const roof = roofFor(b.tags, poly.outer, poly.holes.length, b.height - b.minHeight);
        let geo: THREE.BufferGeometry = new THREE.ExtrudeGeometry(polygonShape(poly.outer, poly.holes), {
          depth: b.height - b.minHeight - (roof?.height ?? 0), bevelEnabled: false, steps: 1
        });
        geo.rotateX(-Math.PI / 2); geo.translate(0, b.minHeight, 0);
        geo.computeVertexNormals(); colored(geo, color);
        if (roof) {
          const top = roofGeometry(poly.outer, b.height - roof.height, roof);
          colored(top, roofColour ?? new THREE.Color(roofPalette[hash % roofPalette.length]));
          const walls = geo;
          geo = mergeGeometries([walls, top])!; walls.dispose(); top.dispose();
        } else if (roofColour) {
          const position = geo.getAttribute("position"), normal = geo.getAttribute("normal"), colors = geo.getAttribute("color");
          for (let i = 0; i < position.count; i++)
            if (normal.getY(i) > .9) colors.setXYZ(i, roofColour.r, roofColour.g, roofColour.b);
        }
        geo.translate(-chunk.center.x, 0, -chunk.center.z);
        chunk.near.push(geo);
        const bounds = new THREE.Box3().setFromBufferAttribute(geo.getAttribute("position") as THREE.BufferAttribute);
        const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
        const simple = new THREE.BoxGeometry(Math.max(1, size.x), size.y, Math.max(1, size.z)).toNonIndexed();
        simple.translate(center.x, center.y, center.z);
        // ExtrudeGeometry supplies UVs/normals; BoxGeometry carries those too.
        colored(simple, color); chunk.far.push(simple);
        chunks.set(key, chunk);
      }
      yield;
    }
    for (const chunk of chunks.values()) {
      const lod = new THREE.LOD(); lod.position.copy(chunk.center);
      const levels: [number, number][][] = [];
      for (const [geometries, range] of [[chunk.near, 0], [chunk.far, 350]] as const) {
        let start = 0;
        levels.push(geometries.map(g => {
          const count = g.getAttribute("position").count;
          start += count;
          return [start - count, count];
        }));
        const merged = mergeGeometries(geometries);
        if (merged) {
          merged.setAttribute("hidden", new THREE.BufferAttribute(new Float32Array(start), 1));
          const mesh = new THREE.Mesh(merged, buildingMaterial);
          chunk.meshes.push(mesh); lod.addLevel(mesh, range);
        }
        geometries.forEach(g => g.dispose());
      }
      ranges.set(chunk, levels);
      lod.addLevel(new THREE.Object3D(), 950); scene.add(lod);
      yield;
    }
  }
  const work = generate();
  const ghosts = new Map<string, THREE.Mesh[]>();
  let hidden = new Set<string>();
  const setHidden = (id: string, value: number) => {
    let ghost = ghosts.get(id);
    for (const { chunk, index } of parts.get(id) ?? []) chunk.meshes.forEach((mesh, level) => {
      const [start, count] = ranges.get(chunk)![level][index];
      const flags = mesh.geometry.getAttribute("hidden") as THREE.BufferAttribute;
      (flags.array as Float32Array).fill(value, start, start + count); flags.needsUpdate = true;
    });
    if (!ghost && value) {
      ghost = (parts.get(id) ?? []).map(({ chunk, index }) => {
        const [start, count] = ranges.get(chunk)![0][index], source = chunk.meshes[0].geometry;
        const geometry = new THREE.BufferGeometry();
        for (const name of ["position", "normal", "color"]) {
          const attribute = source.getAttribute(name);
          geometry.setAttribute(name, new THREE.BufferAttribute(
            (attribute.array as Float32Array).slice(start * 3, (start + count) * 3), 3));
        }
        const mesh = new THREE.Mesh(geometry, ghostMaterial); mesh.position.copy(chunk.center); scene.add(mesh);
        return mesh;
      });
      ghosts.set(id, ghost);
    }
    ghost?.forEach(mesh => { mesh.visible = !!value; });
  };
  return {
    build(budgetMs = Infinity) {
      const until = performance.now() + budgetMs;
      do if (work.next().done) return true; while (performance.now() < until);
      return false;
    },
    // Ghost whatever stands between the camera and the car, reporting each change.
    reveal(camera: THREE.Vector3, car: { x: number; y: number; z: number; heading: number }, onChange: (id: string, value: number) => void) {
      const next = occluders(cells, camera, car, car.heading);
      for (const id of hidden) if (!next.has(id)) { setHidden(id, 0); onChange(id, 0); }
      for (const id of next) if (!hidden.has(id)) { setHidden(id, 1); onChange(id, 1); }
      hidden = next;
    },
    dispose() { buildingMaterial.dispose(); ghostMaterial.dispose(); }
  };
}
