import * as THREE from "three";
import { Edge } from "@/lib/graph";

export const ROAD_COLOURS: Record<string, string> = {
  paving_stones: "#948d84", sett: "#83766a", cobblestone: "#7b6d60", unhewn_cobblestone: "#736454",
  concrete: "#8b9494", "concrete:plates": "#858f8f", compacted: "#a2957c", fine_gravel: "#ab9d81",
  gravel: "#998b72", unpaved: "#998b72", ground: "#8f7d62", dirt: "#8a765a", grass: "#748f5c"
};
export function roadMatrix(edge: Edge, width: number, height: number) {
  const matrix = new THREE.Matrix4(), midpoint = new THREE.Vector3(
    (edge.p[0] + edge.q[0]) / 2, (edge.y + edge.y2) / 2 + height, (edge.p[1] + edge.q[1]) / 2
  );
  const direction = new THREE.Vector3(edge.q[0] - edge.p[0], edge.y2 - edge.y, edge.q[1] - edge.p[1]);
  const rotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction.clone().normalize());
  return matrix.compose(midpoint, rotation, new THREE.Vector3(width, .1, direction.length() + .2));
}
