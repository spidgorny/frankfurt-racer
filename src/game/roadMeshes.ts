import * as THREE from "three";
import { Edge } from "@/lib/graph";
import { SurfaceKind, roadSurface, texturize } from "./surfaces";

export const ROAD_COLOURS: Record<string, string> = {
  paving_stones: "#948d84", sett: "#83766a", cobblestone: "#7b6d60", unhewn_cobblestone: "#736454",
  concrete: "#8b9494", "concrete:plates": "#858f8f", compacted: "#a2957c", fine_gravel: "#ab9d81",
  gravel: "#998b72", unpaved: "#998b72", ground: "#8f7d62", dirt: "#8a765a", grass: "#748f5c"
};
/** A lit road material that keeps `colour` in sunlight, takes shadows and has a faint sheen. */
export const paving = (colour = new THREE.Color("#ffffff")) =>
  new THREE.MeshStandardMaterial({ color: colour.multiplyScalar(.68), roughness: .72 });

export function roadRotation(direction: THREE.Vector3) {
  // Align heading before pitch: shortest-arc rotation can bank a near-northbound ramp onto its side.
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(
    -Math.atan2(direction.y, Math.hypot(direction.x, direction.z)), Math.atan2(direction.x, direction.z), 0, "YXZ"
  ));
}
export function roadMatrix(edge: Edge, width: number, height: number) {
  const matrix = new THREE.Matrix4(), midpoint = new THREE.Vector3(
    (edge.p[0] + edge.q[0]) / 2, (edge.y + edge.y2) / 2 + height, (edge.p[1] + edge.q[1]) / 2
  );
  const direction = new THREE.Vector3(edge.q[0] - edge.p[0], edge.y2 - edge.y, edge.q[1] - edge.p[1]);
  return matrix.compose(midpoint, roadRotation(direction), new THREE.Vector3(width, .1, direction.length() + .2));
}

/** Kerbs, carriageways and junction caps, instanced per surface texture. */
export function createRoadMeshes(edges: Edge[]) {
  const ribbon = new THREE.BoxGeometry(1, 1, 1, 1, 1, 16), cap = new THREE.CylinderGeometry(1, 1, .08, 12);
  const kerb = texturize(new THREE.MeshStandardMaterial({ color: "#d4d8c9", roughness: .88 }), "pavement");
  const curb = new THREE.InstancedMesh(ribbon, kerb, edges.length);
  curb.userData.ground = true;
  edges.forEach((e, i) => curb.setMatrixAt(i, roadMatrix(e, e.width + 2, -.08)));
  const groups = new Map<SurfaceKind, Edge[]>();
  for (const edge of edges) {
    const kind = roadSurface(edge.surface), group = groups.get(kind);
    if (group) group.push(edge); else groups.set(kind, [edge]);
  }
  const dummy = new THREE.Object3D(), meshes: THREE.InstancedMesh[] = [curb];
  for (const [kind, group] of groups) {
    const material = texturize(paving(), kind);
    const road = new THREE.InstancedMesh(ribbon, material, group.length);
    const caps = new THREE.InstancedMesh(cap, material, group.length * 2);
    road.userData.ground = caps.userData.ground = true;
    group.forEach((e, i) => {
      const colour = new THREE.Color(ROAD_COLOURS[e.surface] ?? "#697d7c");
      road.setMatrixAt(i, roadMatrix(e, e.width, .02)); road.setColorAt(i, colour);
      [e.p, e.q].forEach((p, j) => {
        dummy.position.set(p[0], (j ? e.y2 : e.y) + .025, p[1]);
        dummy.scale.set(e.width / 2, 1, e.width / 2); dummy.updateMatrix();
        caps.setMatrixAt(i * 2 + j, dummy.matrix); caps.setColorAt(i * 2 + j, colour);
      });
    });
    meshes.push(road, caps);
  }
  return meshes;
}
