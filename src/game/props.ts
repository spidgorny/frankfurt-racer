import * as THREE from "three";
import { Edge, Graph, cellKey, project } from "@/lib/graph";
import { Point } from "@/lib/model";
import { createStations } from "./stations";

export type StreetObject = [kind: string, x: number, z: number, value?: number];
type Placed = { x: number; y: number; z: number; angle: number; width: number; side?: number };

const CHUNK = 250, VIEW = 350;
const ROADSIDE = new Set(["signal", "stop", "give_way", "bus_stop", "lamp", "speed", "sign", "charging", "fuel"]);

// Maps tag nodes often sit on the road centre line; move furniture to the kerb.
// Objects on footbridges and piers that aren't rendered would float over the river.
export function placeObject(graph: Graph, kind: string, x: number, z: number): Placed | null {
  const placed = atKerb(graph, kind, x, z);
  if (!placed || !graph.inWater([placed.x, placed.z])) return placed;
  const onDeck = (graph.cells.get(cellKey(placed.x, placed.z)) ?? []).some(e => e.overWater && e.enabled &&
    graph.component.has(e.a) && graph.component.has(e.b) && project([placed.x, placed.z], e).distance <= e.width / 2 + 1.5);
  return onDeck ? placed : null;
}

function atKerb(graph: Graph, kind: string, x: number, z: number): Placed | null {
  let nearest: { edge: Edge; point: Point; distance: number; y: number } | null = null;
  for (const edge of graph.cells.get(cellKey(x, z)) ?? []) {
    const found = project([x, z], edge);
    if (!nearest || found.distance < nearest.distance) nearest = { edge, ...found };
  }
  if (!nearest || nearest.distance > 20) return kind === "crossing" ? null : { x, y: 0, z, angle: 0, width: 0 };
  const { edge, point, distance, y } = nearest;
  const angle = Math.atan2(edge.q[0] - edge.p[0], edge.q[1] - edge.p[1]);
  if (kind === "crossing") return distance > edge.width / 2 + 2 ? null : { x: point[0], y, z: point[1], angle, width: edge.width };
  const clearance = edge.width / 2 + (ROADSIDE.has(kind) ? 1.1 : .7);
  if (!ROADSIDE.has(kind) && distance >= clearance) return { x, y: 0, z, angle, width: edge.width };
  // Keep the side the object was mapped on, defaulting to the right of the way.
  const rightX = -Math.cos(angle), rightZ = Math.sin(angle);
  const side = (x - point[0]) * rightX + (z - point[1]) * rightZ < -.5 ? -1 : 1;
  return { x: point[0] + rightX * side * clearance, y, z: point[1] + rightZ * side * clearance, angle, width: edge.width, side };
}

function textTexture(text: string) {
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff"; context.beginPath(); context.arc(64, 64, 62, 0, Math.PI * 2); context.fill();
  context.strokeStyle = "#c8242c"; context.lineWidth = 16; context.beginPath(); context.arc(64, 64, 55, 0, Math.PI * 2); context.stroke();
  context.fillStyle = "#14181a"; context.font = `700 ${text.length > 2 ? 46 : 60}px system-ui, sans-serif`;
  context.textAlign = "center"; context.textBaseline = "middle"; context.fillText(text, 64, 68);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function badgeTexture(text: string, background: string) {
  const canvas = document.createElement("canvas"); canvas.width = 256; canvas.height = 128;
  const context = canvas.getContext("2d")!;
  context.fillStyle = background; context.fillRect(0, 0, 256, 128);
  context.fillStyle = "#fff"; context.font = "700 64px system-ui, sans-serif";
  context.textAlign = "center"; context.textBaseline = "middle"; context.fillText(text, 128, 68, 236);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createProps(graph: Graph, scene: THREE.Object3D, objects: StreetObject[]) {
  const groups = new Map<string, Placed[]>(), textures: THREE.Texture[] = [], meshes: THREE.InstancedMesh[] = [];
  for (const [kind, x, z, value] of objects) {
    const placed = placeObject(graph, kind, x, z);
    if (!placed) continue;
    const key = kind === "speed" ? `speed:${value}` : kind;
    const list = groups.get(key);
    if (list) list.push(placed); else groups.set(key, [placed]);
  }
  const lit = (color: string) => new THREE.MeshStandardMaterial({ color, roughness: .85, flatShading: true });
  const glow = (color: string) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
  const dummy = new THREE.Object3D();
  // Instanced per part and per map chunk, so distant and off-screen furniture costs nothing.
  // Offsets are local to the object (x across, y up, z along the road).
  type Offset = [number, number, number];
  const add = (list: Placed[], geometry: THREE.BufferGeometry, material: THREE.Material, offsets: Offset[] | ((item: Placed) => Offset[])) => {
    const chunks = new Map<string, Placed[]>();
    for (const item of list) {
      const key = `${Math.floor(item.x / CHUNK)},${Math.floor(item.z / CHUNK)}`, chunk = chunks.get(key);
      if (chunk) chunk.push(item); else chunks.set(key, [item]);
    }
    for (const chunk of chunks.values()) {
      const parts = chunk.map(item => ({ item, offsets: typeof offsets === "function" ? offsets(item) : offsets }));
      const mesh = new THREE.InstancedMesh(geometry, material, parts.reduce((n, part) => n + part.offsets.length, 0));
      let index = 0;
      for (const { item, offsets: local } of parts) for (const [x, y, z] of local) {
        const sin = Math.sin(item.angle), cos = Math.cos(item.angle);
        dummy.position.set(item.x + x * cos + z * sin, item.y + y, item.z - x * sin + z * cos);
        dummy.rotation.set(0, item.angle, 0); dummy.updateMatrix(); mesh.setMatrixAt(index++, dummy.matrix);
      }
      mesh.computeBoundingSphere(); meshes.push(mesh); scene.add(mesh);
    }
  };
  const pole = (list: Placed[], height: number) =>
    add(list, new THREE.CylinderGeometry(.08, .1, height, 6), lit("#59666a"), [[0, height / 2, 0]]);
  const box = (x: number, y: number, z: number) => new THREE.BoxGeometry(x, y, z);
  const facing = (geometry: THREE.BufferGeometry) => geometry.rotateX(Math.PI / 2);
  const signals: THREE.MeshBasicMaterial[] = [];
  for (const [key, list] of groups) {
    const [kind, value] = key.split(":");
    if (kind === "tree") {
      add(list, new THREE.CylinderGeometry(.18, .24, 2.4, 6), lit("#76604a"), [[0, 1.2, 0]]);
      add(list, new THREE.IcosahedronGeometry(1.7, 0), lit("#5f8f5a"), [[0, 3.6, 0]]);
    } else if (kind === "crossing") {
      add(list, box(.55, .03, 3), glow("#f4f4ec"), item => {
        const count = Math.max(3, Math.floor(item.width / 1.1));
        return Array.from({ length: count }, (_, i) => [(i - (count - 1) / 2) * 1.1, .1, 0] as Offset);
      });
    } else if (kind === "lamp") {
      pole(list, 6);
      add(list, box(.7, .22, .35), glow("#ffe9a8"), [[0, 6.05, 0]]);
    } else if (kind === "signal") {
      // Two phase groups so crossing streets don't show the same colour.
      const phases = [list.filter(i => Math.abs(Math.sin(i.angle)) < .707), list.filter(i => Math.abs(Math.sin(i.angle)) >= .707)];
      pole(list, 3.4);
      add(list, box(.55, 1.45, .45), lit("#1d2528"), [[0, 4.1, 0]]);
      for (const phase of phases) for (let colour = 0; colour < 3; colour++) {
        const material = glow("#333333");
        signals.push(material);
        add(phase, new THREE.SphereGeometry(.17, 8, 6), material, [[0, 4.55 - colour * .45, -.22], [0, 4.55 - colour * .45, .22]]);
      }
    } else if (kind === "stop") {
      pole(list, 2.4); add(list, facing(new THREE.CylinderGeometry(.7, .7, .08, 8)), lit("#c8242c"), [[0, 2.8, 0]]);
    } else if (kind === "give_way") {
      pole(list, 2.4); add(list, facing(new THREE.CylinderGeometry(.75, .75, .08, 3)), lit("#c8242c"), [[0, 2.8, 0]]);
    } else if (kind === "speed") {
      const texture = textTexture(value); textures.push(texture);
      pole(list, 2.4);
      add(list, new THREE.CircleGeometry(.75, 24), new THREE.MeshBasicMaterial({ map: texture }), [[0, 2.95, -.11]]);
      add(list, new THREE.CircleGeometry(.75, 24).rotateY(Math.PI), new THREE.MeshBasicMaterial({ map: texture }), [[0, 2.95, -.13]]);
    } else if (kind === "sign") {
      pole(list, 2.4); add(list, box(.9, .9, .08), lit("#2562a8"), [[0, 2.8, 0]]);
    } else if (kind === "charging" || kind === "fuel") {
      const charger = kind === "charging", height = charger ? 3.2 : 5;
      const texture = badgeTexture(charger ? "⚡ EV" : "FUEL", charger ? "#12805a" : "#b9362f");
      textures.push(texture);
      const face = new THREE.MeshBasicMaterial({ map: texture });
      pole(list, height);
      add(list, new THREE.PlaneGeometry(1.8, .9), face, [[0, height + .4, .02]]);
      add(list, new THREE.PlaneGeometry(1.8, .9).rotateY(Math.PI), face, [[0, height + .4, -.02]]);
      if (charger) {
        add(list, box(.45, 1.5, .5), lit("#eef2ef"), [[0, .75, .55]]);
        add(list, box(.48, .25, .53), glow("#35d07f"), [[0, 1.4, .55]]);
      }
    } else if (kind === "memorial") {
      add(list, box(.9, .25, .9), lit("#8f8c84"), [[0, .12, 0]]);
      add(list, box(.5, 1.6, .25), lit("#a9a49a"), [[0, 1.05, 0]]);
    } else if (kind === "artwork") {
      add(list, box(.8, .7, .8), lit("#cfc6b2"), [[0, .35, 0]]);
      add(list, new THREE.TorusKnotGeometry(.45, .14, 40, 6), lit("#c76b3f"), [[0, 1.45, 0]]);
    } else if (kind === "bench") {
      add(list, box(.55, .18, 1.6), lit("#8a6844"), [[0, .5, 0]]);
      add(list, box(.12, .5, 1.6), lit("#8a6844"), [[.3, .85, 0]]);
    } else if (kind === "waste_basket") {
      add(list, new THREE.CylinderGeometry(.28, .22, .9, 8), lit("#d4642c"), [[0, .45, 0]]);
    } else if (kind === "post_box") {
      add(list, box(.55, 1.2, .5), lit("#f2c230"), [[0, .6, 0]]);
    } else if (kind === "fountain") {
      add(list, new THREE.CylinderGeometry(1.7, 1.85, .5, 16), lit("#c9c3b4"), [[0, .25, 0]]);
      add(list, new THREE.CylinderGeometry(1.45, 1.45, .08, 16), glow("#7fc4dc"), [[0, .52, 0]]);
      add(list, new THREE.CylinderGeometry(.18, .3, 1.2, 8), lit("#c9c3b4"), [[0, 1, 0]]);
      add(list, new THREE.ConeGeometry(.35, 1.1, 8).rotateX(Math.PI), glow("#cdeefa"), [[0, 2.1, 0]]);
    } else if (kind === "parking") {
      const texture = badgeTexture("P", "#1f5fa8"); textures.push(texture);
      const face = new THREE.MeshBasicMaterial({ map: texture });
      pole(list, 2.8);
      add(list, new THREE.PlaneGeometry(1.4, .9), face, [[0, 3.2, .02]]);
      add(list, new THREE.PlaneGeometry(1.4, .9).rotateY(Math.PI), face, [[0, 3.2, -.02]]);
    } else if (kind === "hydrant") {
      add(list, new THREE.CylinderGeometry(.18, .22, .75, 8), lit("#b9362f"), [[0, .37, 0]]);
    }
  }
  // Shelters open towards the road.
  const shelters = createStations(scene, (groups.get("bus_stop") ?? []).map(({ x, y, z, angle, side }) =>
    ({ x, y, z, angle: side === -1 ? angle + Math.PI : angle })));
  const colours = ["#ff453a", "#ffcc33", "#35d07f"];
  return {
    update(timeMs: number, x: number, z: number) {
      shelters.update(x, z);
      for (const mesh of meshes) {
        const { center, radius } = mesh.boundingSphere!;
        mesh.visible = Math.hypot(center.x - x, center.z - z) - radius < VIEW;
      }
      signals.forEach((material, i) => {
        const group = Math.floor(i / 3) % 2, colour = i % 3;
        const second = (timeMs / 1000 + group * 10) % 20;
        const active = second < 8 ? 2 : second < 10 ? 1 : second < 18 ? 0 : 1;
        material.color.set(colour === active ? colours[colour] : "#30393c");
      });
    },
    dispose() {
      shelters.dispose();
      textures.forEach(t => t.dispose());
      meshes.forEach(mesh => { scene.remove(mesh); mesh.dispose(); });
      // Chunks share geometry and material; dispose each once.
      new Set(meshes.map(m => m.geometry)).forEach(g => g.dispose());
      new Set(meshes.map(m => m.material as THREE.Material)).forEach(m => m.dispose());
    }
  };
}
