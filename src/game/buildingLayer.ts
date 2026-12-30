import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { occluders } from "@/lib/buildings";
import { Shaped } from "@/lib/lod2";
import { Point } from "@/lib/model";
import { buildingGeometry } from "./buildingMesh";
import { STYLE, paintFacades } from "./facadeShader";

type Chunk = {
  near: THREE.BufferGeometry[]; far: THREE.BufferGeometry[]; center: THREE.Vector3;
  ids: string[]; meshes: THREE.Mesh[];
};
type Part = { chunk: Chunk; index: number };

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
export function createBuildings(scene: THREE.Object3D, { buildings, cells }: { buildings: Shaped[]; cells: Map<string, Shaped[]> }) {
  const chunks = new Map<string, Chunk>(), parts = new Map<string, Part[]>();
  const buildingMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .9, flatShading: true });
  // Only fading buildings leave the opaque batches, retaining their facade detail.
  buildingMaterial.onBeforeCompile = shader => {
    shader.vertexShader = `attribute float hidden;\nvarying float vHidden;\n${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvHidden = hidden;");
    shader.fragmentShader = `varying float vHidden;\n${shader.fragmentShader}`
      .replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\nif (vHidden > .5) discard;");
    paintFacades(shader);
  };
  const ghostMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .9, flatShading: true,
    transparent: true, depthWrite: false });
  const ranges = new Map<Chunk, [number, number][][]>();

  function* generate() {
    for (const b of buildings) {
      // LoD2 roof outlines together make one building.
      for (const poly of b.roofs ? b.polygons.slice(0, 1) : b.polygons) {
        const p = poly.outer[0], key = `${Math.floor(p[0] / 180)},${Math.floor(p[1] / 180)}`;
        const chunk = chunks.get(key) ?? { near: [], far: [], ids: [], meshes: [],
          center: new THREE.Vector3(Math.floor(p[0] / 180) * 180 + 90, 0, Math.floor(p[1] / 180) * 180 + 90) };
        const owned = parts.get(b.id) ?? [];
        owned.push({ chunk, index: chunk.ids.length }); parts.set(b.id, owned);
        chunk.ids.push(b.id);
        const { geometry: geo, wall } = buildingGeometry(b, poly, b.roofs);
        geo.translate(-chunk.center.x, 0, -chunk.center.z);
        chunk.near.push(geo);
        const bounds = new THREE.Box3().setFromBufferAttribute(geo.getAttribute("position") as THREE.BufferAttribute);
        const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
        const simple = new THREE.BoxGeometry(Math.max(1, size.x), size.y, Math.max(1, size.z)).toNonIndexed();
        simple.translate(center.x, center.y, center.z);
        // Distant boxes are plain, but must carry the same attributes to be merged.
        simple.deleteAttribute("uv");
        const count = simple.getAttribute("position").count;
        simple.setAttribute("facade", new THREE.BufferAttribute(new Float32Array(count * 4), 4));
        simple.setAttribute("style", new THREE.BufferAttribute(new Float32Array(count * 2).map((_, i) => i % 2 ? 0 : STYLE.plain), 2));
        colored(simple, wall); chunk.far.push(simple);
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
  const ghosts = new Map<string, { meshes: THREE.Mesh[]; material: THREE.MeshStandardMaterial }>();
  let hidden = new Map<string, number>();
  const setHidden = (id: string, value: number) => {
    let ghost = ghosts.get(id);
    const active = value > 0;
    if (!!hidden.get(id) !== active) for (const { chunk, index } of parts.get(id) ?? []) chunk.meshes.forEach((mesh, level) => {
      const [start, count] = ranges.get(chunk)![level][index];
      const flags = mesh.geometry.getAttribute("hidden") as THREE.BufferAttribute;
      (flags.array as Float32Array).fill(active ? 1 : 0, start, start + count); flags.needsUpdate = true;
    });
    if (!ghost && value) {
      const material = ghostMaterial.clone(); material.onBeforeCompile = paintFacades;
      const meshes = (parts.get(id) ?? []).map(({ chunk, index }) => {
        const [start, count] = ranges.get(chunk)![0][index], source = chunk.meshes[0].geometry;
        const geometry = new THREE.BufferGeometry();
        for (const name of ["position", "normal", "color", "facade", "style"]) {
          const attribute = source.getAttribute(name);
          geometry.setAttribute(name, new THREE.BufferAttribute(
            (attribute.array as Float32Array).slice(start * attribute.itemSize, (start + count) * attribute.itemSize), attribute.itemSize));
        }
        const mesh = new THREE.Mesh(geometry, material); mesh.position.copy(chunk.center); scene.add(mesh);
        return mesh;
      });
      ghost = { meshes, material };
      ghosts.set(id, ghost);
    }
    if (ghost) {
      ghost.material.opacity = 1 - .86 * value;
      ghost.meshes.forEach(mesh => { mesh.visible = active; });
    }
  };
  return {
    build(budgetMs = Infinity) {
      const until = performance.now() + budgetMs;
      do if (work.next().done) return true; while (performance.now() < until);
      return false;
    },
    // Report continuous fade amounts so wall-mounted signs follow their building.
    reveal(camera: THREE.Vector3, car: { x: number; y: number; z: number; heading: number }, onChange: (id: string, value: number) => void) {
      const next = occluders(cells, camera, car, car.heading);
      for (const id of hidden.keys()) if (!next.has(id)) { setHidden(id, 0); onChange(id, 0); }
      for (const [id, value] of next) if (value !== hidden.get(id)) { setHidden(id, value); onChange(id, value); }
      hidden = next;
    },
    dispose() {
      buildingMaterial.dispose(); ghostMaterial.dispose();
      for (const ghost of ghosts.values()) {
        ghost.material.dispose();
        ghost.meshes.forEach(mesh => { scene.remove(mesh); mesh.geometry.dispose(); });
      }
    }
  };
}
