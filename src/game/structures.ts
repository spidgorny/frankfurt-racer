import * as THREE from "three";
import { Edge, Graph, cellKey, project } from "@/lib/graph";
import { Point } from "@/lib/model";
import { WaterPolygon } from "@/lib/water";

export const WATER_LEVEL = -5.5;

function rippleTexture() {
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#4f8ba3"; context.fillRect(0, 0, 256, 256);
  context.lineCap = "round"; context.lineWidth = 2.5;
  let seed = 7;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < 90; i++) {
    const x = 14 + next() * 200, y = 8 + next() * 240, length = 8 + next() * 28;
    context.strokeStyle = `rgba(205,235,240,${.12 + next() * .28})`;
    context.beginPath(); context.moveTo(x, y); context.quadraticCurveTo(x + length / 2, y - 4, x + length, y); context.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace; texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(1 / 48, 1 / 48);
  return texture;
}

// Vertical quads between two points, gathered into one mesh per material.
function walls(color: string) {
  const positions: number[] = [];
  return {
    add(a: Point, b: Point, topA: number, topB: number, bottomA: number, bottomB: number) {
      positions.push(a[0], bottomA, a[1], b[0], bottomB, b[1], b[0], topB, b[1],
        a[0], bottomA, a[1], b[0], topB, b[1], a[0], topA, a[1]);
    },
    mesh() {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.computeVertexNormals();
      return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: .9, side: THREE.DoubleSide }));
    }
  };
}

// River surface and quays, plus the decks, parapets, piers and ramp walls that hold the roads up.
export function createStructures(scene: THREE.Scene, graph: Graph, roads: Edge[], water: WaterPolygon[]) {
  const quay = walls("#a9a292"), stone = walls("#cfc6b2"), deck = walls("#8f8c84");
  const { minX, minZ, maxX, maxZ } = graph.bounds;
  const boundary = (a: Point, b: Point) =>
    [[0, minX], [0, maxX], [1, minZ], [1, maxZ]].some(([axis, v]) => Math.abs(a[axis] - v) < 1 && Math.abs(b[axis] - v) < 1);

  const texture = rippleTexture();
  const surface = new THREE.MeshStandardMaterial({ map: texture, roughness: .35, metalness: .1 });
  for (const { outer, holes } of water) {
    const shape = new THREE.Shape(outer.map(p => new THREE.Vector2(p[0], -p[1])));
    holes.forEach(ring => shape.holes.push(new THREE.Path(ring.map(p => new THREE.Vector2(p[0], -p[1])))));
    const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), surface);
    mesh.rotation.x = -Math.PI / 2; mesh.position.y = WATER_LEVEL; scene.add(mesh);
    for (const ring of [outer, ...holes]) for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      // Water cut at a map tile border leaves a perfectly straight edge inside the river.
      if (boundary(a, b) || Math.abs(a[0] - b[0]) < .02 || Math.abs(a[1] - b[1]) < .02) continue;
      quay.add(a, b, -.04, -.04, -7, -7);
      stone.add(a, b, .22, .22, -.3, -.3);
    }
  }

  const onOtherRoad = (p: Point, own: Edge, y: number) => (graph.cells.get(cellKey(...p)) ?? []).some(e => {
    if (e === own) return false;
    const found = project(p, e);
    return found.distance < e.width / 2 - .2 && Math.abs(found.y - y) < 1;
  });
  const piers: [number, number, number, number][] = [];
  for (const edge of roads) {
    const dx = (edge.q[0] - edge.p[0]) / edge.length, dz = (edge.q[1] - edge.p[1]) / edge.length;
    const pieces = Math.max(1, Math.ceil(edge.length / 5)), offset = edge.width / 2 + .7;
    for (let i = 0; i < pieces; i++) {
      const t0 = i / pieces, t1 = (i + 1) / pieces;
      const y0 = edge.y + (edge.y2 - edge.y) * t0, y1 = edge.y + (edge.y2 - edge.y) * t1;
      const raised = Math.max(y0, y1) > .25, sunk = Math.min(y0, y1) < -.25;
      if (!edge.overWater && !raised && !sunk) continue;
      for (const side of [-offset, offset]) {
        const at = (t: number): Point => [edge.p[0] + (edge.q[0] - edge.p[0]) * t - dz * side,
          edge.p[1] + (edge.q[1] - edge.p[1]) * t + dx * side];
        const a = at(t0), b = at(t1), mid = at((t0 + t1) / 2);
        if (onOtherRoad(mid, edge, (y0 + y1) / 2)) continue;
        if (sunk) stone.add(a, b, .3, .3, y0, y1);
        else if (edge.overWater && graph.inWater(mid)) {
          stone.add(a, b, y0 + 1, y1 + 1, y0, y1);
          deck.add(a, b, y0, y1, y0 - 1.4, y1 - 1.4);
        } else if (edge.bridge && !edge.overWater && raised) {
          stone.add(a, b, y0 + 1, y1 + 1, y0, y1);
          deck.add(a, b, y0, y1, y0 - .9, y1 - .9);
        } else if (!edge.bridge && raised) quay.add(a, b, y0 + .35, y1 + .35, Math.min(0, y0), Math.min(0, y1));
      }
    }
    if (edge.overWater) for (let d = Math.min(14, edge.length / 2); d < edge.length; d += 34) {
      const t = d / edge.length;
      const p: Point = [edge.p[0] + (edge.q[0] - edge.p[0]) * t, edge.p[1] + (edge.q[1] - edge.p[1]) * t];
      if (graph.inWater(p) && !piers.some(o => Math.hypot(o[0] - p[0], o[1] - p[1]) < 24))
        piers.push([p[0], p[1], Math.atan2(dx, dz), edge.width]);
    }
  }
  const pierMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: "#b3ac9b", roughness: .9 }), piers.length);
  const dummy = new THREE.Object3D();
  piers.forEach(([x, z, angle, width], i) => {
    dummy.position.set(x, (WATER_LEVEL - 1) / 2 - .5, z); dummy.rotation.set(0, angle, 0);
    dummy.scale.set(width, -WATER_LEVEL, 3); dummy.updateMatrix(); pierMesh.setMatrixAt(i, dummy.matrix);
  });
  scene.add(pierMesh, quay.mesh(), stone.mesh(), deck.mesh());

  return {
    update(timeMs: number) { texture.offset.set((timeMs / 26000) % 1, (timeMs / 61000) % 1); },
    dispose() { texture.dispose(); }
  };
}
