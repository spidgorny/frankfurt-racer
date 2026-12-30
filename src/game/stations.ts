import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** A stop to draw. Local +x, after turning by `angle`, faces the road or track; z runs along it. */
export type Station = { x: number; y: number; z: number; angle: number; platform?: boolean; name?: string };

const CHUNK = 250, VIEW = 350, PLATFORM = .24;

const box = (width: number, height: number, length: number, x: number, y: number, z: number) =>
  new THREE.BoxGeometry(width, height, length).translate(x, y, z);

function canvasTexture(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  draw(canvas.getContext("2d")!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 4;
  return texture;
}

// The German stop sign: a green H on a yellow disc.
const stopSign = () => canvasTexture(128, 128, c => {
  c.fillStyle = "#f6d21a"; c.beginPath(); c.arc(64, 64, 62, 0, Math.PI * 2); c.fill();
  c.strokeStyle = c.fillStyle = "#0b6b3a"; c.lineWidth = 10; c.beginPath(); c.arc(64, 64, 52, 0, Math.PI * 2); c.stroke();
  c.font = "700 76px Arial, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("H", 64, 69);
});

const nameBoard = (name: string) => canvasTexture(320, 56, c => {
  c.fillStyle = "#0b6b3a"; c.fillRect(0, 0, 320, 56);
  c.fillStyle = "#fff"; c.font = "700 30px Arial, sans-serif"; c.textAlign = "center"; c.textBaseline = "middle";
  c.fillText(name, 160, 30, 304);
});

export function createStations(scene: THREE.Object3D, stations: Station[]) {
  const textures: THREE.Texture[] = [];
  const solid = (color: string) => new THREE.MeshStandardMaterial({ color, roughness: .8, flatShading: true });
  const textured = (map: THREE.Texture) => { textures.push(map); return new THREE.MeshBasicMaterial({ map }); };
  const merged = (pieces: THREE.BufferGeometry[]) => {
    const result = mergeGeometries(pieces);
    pieces.forEach(piece => piece.dispose());
    return result;
  };
  const frame = merged([
    ...[-.7, .5].flatMap(x => [-1.7, 1.7].map(z => box(.09, 2.4, .09, x, 1.2, z))),
    box(1.65, .12, 3.9, -.1, 2.46, 0), box(.09, .5, .09, -.5, .25, -.9), box(.09, .5, .09, -.5, .25, .9),
    box(.07, 2.9, .07, .55, 1.45, 2.6)
  ]);
  const shelter: [THREE.BufferGeometry, THREE.Material][] = [
    [frame, solid("#3d494e")],
    [merged([box(.05, 1.8, 3.35, -.72, 1.3, 0), box(1.15, 1.8, .05, -.1, 1.3, -1.7)]),
      new THREE.MeshStandardMaterial({ color: "#bfe4ea", transparent: true, opacity: .38, depthWrite: false, roughness: .2 })],
    [box(.45, .08, 2.4, -.45, .54, 0), solid("#9a6a3f")],
    [merged([new THREE.CircleGeometry(.42, 20).translate(.55, 3.1, 2.63),
      new THREE.CircleGeometry(.42, 20).rotateY(Math.PI).translate(.55, 3.1, 2.57)]), textured(stopSign())]
  ];
  const platform: [THREE.BufferGeometry, THREE.Material][] = [
    [box(1.9, PLATFORM, 24, 0, PLATFORM / 2, 0), solid("#b9b7ae")],
    [box(.22, .03, 24, .72, PLATFORM + .01, 0), solid("#f1c83a")]
  ];
  const face = new THREE.PlaneGeometry(2.6, .45);
  const boards = new Map<string, THREE.MeshBasicMaterial>();

  const chunks = new Map<string, Station[]>();
  for (const station of stations) {
    const key = `${Math.floor(station.x / CHUNK)},${Math.floor(station.z / CHUNK)}`, chunk = chunks.get(key);
    if (chunk) chunk.push(station); else chunks.set(key, [station]);
  }
  const dummy = new THREE.Object3D();
  const groups = [...chunks].map(([key, list]) => {
    const [cx, cz] = key.split(",").map(Number), group = new THREE.Group();
    const instance = (parts: typeof shelter, items: Station[], lift: (item: Station) => number) => {
      if (!items.length) return;
      for (const [geometry, material] of parts) {
        const mesh = new THREE.InstancedMesh(geometry, material, items.length);
        items.forEach((item, i) => {
          dummy.position.set(item.x, item.y + lift(item), item.z); dummy.rotation.set(0, item.angle, 0);
          dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
        });
        mesh.computeBoundingSphere(); group.add(mesh);
      }
    };
    instance(shelter, list, item => item.platform ? PLATFORM : 0);
    instance(platform, list.filter(item => item.platform), () => 0);
    group.visible = false; scene.add(group);
    return { group, list, x: (cx + .5) * CHUNK, z: (cz + .5) * CHUNK, named: false };
  });

  // Name boards are only drawn once the player first comes near.
  const addBoards = (group: THREE.Group, list: Station[]) => {
    for (const { x, y, z, angle, platform: raised, name } of list) {
      if (!name) continue;
      let material = boards.get(name);
      if (!material) boards.set(name, material = textured(nameBoard(name)));
      for (const turn of [Math.PI / 2, -Math.PI / 2]) {
        const mesh = new THREE.Mesh(face, material), out = turn > 0 ? .73 : .71;
        mesh.position.set(x + Math.cos(angle) * out, y + (raised ? PLATFORM : 0) + 2.77, z - Math.sin(angle) * out);
        mesh.rotation.y = angle + turn; group.add(mesh);
      }
    }
  };

  return {
    update(x: number, z: number) {
      for (const chunk of groups) {
        chunk.group.visible = Math.hypot(chunk.x - x, chunk.z - z) < VIEW + CHUNK;
        if (chunk.group.visible && !chunk.named) { addBoards(chunk.group, chunk.list); chunk.named = true; }
      }
    },
    dispose() {
      for (const { group } of groups) {
        scene.remove(group);
        group.children.forEach(mesh => { if (mesh instanceof THREE.InstancedMesh) mesh.dispose(); });
      }
      [...shelter, ...platform].forEach(([geometry, material]) => { geometry.dispose(); material.dispose(); });
      boards.forEach(material => material.dispose()); face.dispose();
      textures.forEach(texture => texture.dispose());
    }
  };
}
