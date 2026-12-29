import * as THREE from "three";
import { Graph, Edge, cellKey, project } from "@/lib/graph";
import { Point } from "@/lib/model";

export type StreetSign = { name: string; junction: string; point: Point; y: number; angle: number };

// Use physical connections, not directed adjacency, so one-way roads still form crossings.
export function streetSigns(graph: Graph, collides: (p: Point, y: number) => boolean): StreetSign[] {
  const junctions = new Map<string, Edge[]>();
  for (const edge of graph.edges) {
    if (!edge.enabled || !graph.component.has(edge.a) || !graph.component.has(edge.b)) continue;
    for (const id of [edge.a, edge.b]) {
      const edges = junctions.get(id) ?? [];
      edges.push(edge); junctions.set(id, edges);
    }
  }
  const signs: StreetSign[] = [];
  for (const [junction, edges] of junctions) {
    if (edges.length < 3) continue;
    const node = graph.nodes.get(junction)!;
    const directions = edges.map(edge => {
      const other = edge.a === junction ? edge.q : edge.p;
      return [(other[0] - node[0]) / edge.length, (other[1] - node[1]) / edge.length] as Point;
    });
    if (!directions.some((a, i) => directions.slice(i + 1).some(b => Math.abs(a[0] * b[1] - a[1] * b[0]) > .25))) continue;
    const named = new Set<string>();
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i];
      if (edge.name === "Unnamed street" || named.has(edge.name)) continue;
      const [dx, dz] = directions[i], offset = edge.width / 2 + 1.2;
      let found: StreetSign | undefined;
      for (const along of [8, 12, 16]) {
        for (const side of [1, -1]) {
          const point: Point = [node[0] + dx * along - dz * offset * side, node[1] + dz * along + dx * offset * side];
          const y = edge.a === junction
            ? edge.y + (edge.y2 - edge.y) * Math.min(along / edge.length, 1)
            : edge.y2 + (edge.y - edge.y2) * Math.min(along / edge.length, 1);
          const { minX, maxX, minZ, maxZ } = graph.bounds;
          if (point[0] < minX || point[0] > maxX || point[1] < minZ || point[1] > maxZ ||
              graph.inWater(point) || collides(point, y)) continue;
          const onRoad = (graph.cells.get(cellKey(...point)) ?? []).some(other => {
            const nearest = project(point, other);
            return Math.abs(nearest.y - y) < 1.5 && nearest.distance < other.width / 2 + .6;
          });
          // Split carriageways create clusters of junction nodes; don't repeat or stack boards there.
          const crowded = signs.some(other => {
            const gap = Math.hypot(other.point[0] - point[0], other.point[1] - point[1]);
            return gap < (other.name === edge.name ? 40 : 4);
          });
          if (!onRoad && !crowded) {
            found = { name: edge.name, junction, point, y, angle: Math.atan2(dx, dz) };
            break;
          }
        }
        if (found) break;
      }
      if (found) { signs.push(found); named.add(edge.name); }
    }
  }
  return signs;
}

function signTexture(name: string) {
  const canvas = document.createElement("canvas"), context = canvas.getContext("2d")!;
  const font = "600 40px system-ui, sans-serif";
  context.font = font;
  canvas.width = Math.min(2048, Math.ceil(context.measureText(name).width) + 40); canvas.height = 64;
  context.fillStyle = "#1d4f8f"; context.fillRect(0, 0, canvas.width, 64);
  context.strokeStyle = "#fff"; context.lineWidth = 3; context.strokeRect(4, 4, canvas.width - 8, 56);
  context.font = font; context.fillStyle = "#fff"; context.textBaseline = "middle";
  context.fillText(name, 20, 34, canvas.width - 40);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, aspect: canvas.width / 64 };
}

export function createStreetLabels(graph: Graph, scene: THREE.Object3D, collides: (p: Point, y: number) => boolean) {
  const textures = new Map<string, { texture: THREE.CanvasTexture; aspect: number; material: THREE.MeshBasicMaterial }>();
  const chunks = new Map<string, { group: THREE.Group; x: number; z: number }>();
  const poleGeometry = new THREE.CylinderGeometry(.065, .085, 3, 6);
  const poleMaterial = new THREE.MeshStandardMaterial({ color: "#59666a", roughness: .85 });
  const boardGeometry = new THREE.PlaneGeometry(1, 1);
  for (const sign of streetSigns(graph, collides)) {
    const cx = Math.floor(sign.point[0] / 160), cz = Math.floor(sign.point[1] / 160), key = `${cx},${cz}`;
    let chunk = chunks.get(key);
    if (!chunk) {
      chunk = { group: new THREE.Group(), x: cx * 160 + 80, z: cz * 160 + 80 };
      chunks.set(key, chunk); scene.add(chunk.group);
    }
    let entry = textures.get(sign.name);
    if (!entry) {
      const image = signTexture(sign.name);
      entry = { ...image, material: new THREE.MeshBasicMaterial({ map: image.texture, toneMapped: false }) };
      textures.set(sign.name, entry);
    }
    const pole = new THREE.Mesh(poleGeometry, poleMaterial);
    pole.position.set(sign.point[0], sign.y + 1.5, sign.point[1]); chunk.group.add(pole);
    for (const back of [false, true]) {
      const board = new THREE.Mesh(boardGeometry, entry.material);
      board.position.set(sign.point[0] + Math.sin(sign.angle) * (back ? -.02 : .02), sign.y + 3.05,
        sign.point[1] + Math.cos(sign.angle) * (back ? -.02 : .02));
      board.rotation.y = sign.angle + (back ? Math.PI : 0);
      board.scale.set(Math.min(7, Math.max(1.4, entry.aspect * .8)), .8, 1);
      chunk.group.add(board);
    }
  }
  return {
    update(x: number, z: number) {
      for (const chunk of chunks.values())
        chunk.group.visible = Math.hypot(chunk.x - x, chunk.z - z) < 375;
    },
    dispose() {
      for (const { group } of chunks.values()) scene.remove(group);
      for (const { texture, material } of textures.values()) { texture.dispose(); material.dispose(); }
      poleGeometry.dispose(); poleMaterial.dispose(); boardGeometry.dispose();
    }
  };
}
