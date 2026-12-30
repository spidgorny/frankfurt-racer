import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { CAR_LENGTH, CAR_WIDTH, Life, Vehicle } from "@/lib/traffic";
import { createTrams } from "./tramModel";

const CARS = 420, FLOCKS = 4, FLOCK = 9;
const PAINT = ["#e8e4da", "#2b3035", "#9aa3a8", "#b23b32", "#2f5f8f", "#d9a53a", "#4c7a5a", "#6d5b78"];

const box = (width: number, height: number, length: number, x: number, y: number, z: number) =>
  new THREE.BoxGeometry(width, height, length).translate(x, y, z);

function carParts(): [THREE.BufferGeometry, THREE.Material][] {
  const solid = (color: string, roughness = .55, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const merge = (pieces: THREE.BufferGeometry[]) => {
    const merged = mergeGeometries(pieces);
    pieces.forEach(piece => piece.dispose());
    return merged;
  };
  const half = CAR_LENGTH / 2, side = CAR_WIDTH / 2;
  const body = merge([box(CAR_WIDTH, .62, CAR_LENGTH, 0, .66, 0), box(CAR_WIDTH - .28, .1, 1.7, 0, 1.6, -.35)]);
  const glass = merge([box(CAR_WIDTH - .2, .6, 2.1, 0, 1.25, -.35)]);
  const wheels = merge([-1, 1].flatMap(x => [-1, 1].map(z =>
    new THREE.CylinderGeometry(.34, .34, .24, 10).rotateZ(Math.PI / 2).translate(x * (side - .1), .34, z * (half - .75)))));
  const heads = merge([-.6, .6].map(x => box(.36, .14, .05, x, .76, half)));
  const tails = merge([-.6, .6].map(x => box(.36, .14, .05, x, .76, -half)));
  return [[body, solid("#ffffff", .28, .4)], [glass, solid("#1c2a33", .08, .85)], [wheels, solid("#171a1c", .9)],
    [heads, new THREE.MeshBasicMaterial({ color: "#fff3cf" })], [tails, new THREE.MeshBasicMaterial({ color: "#a92a22" })]];
}

/** Trams, cars and birds: everything in the city that isn't the player or a building. */
export function createLife(scene: THREE.Object3D) {
  const dummy = new THREE.Object3D(), colour = new THREE.Color();
  const trams = createTrams(scene);
  const parts = carParts().map(([geometry, material], i) => {
    const mesh = new THREE.InstancedMesh(geometry, material, CARS);
    // Paint colours are set per car on the body only.
    if (!i) for (let n = 0; n < CARS; n++) mesh.setColorAt(n, colour.set(PAINT[0]));
    mesh.count = 0; mesh.frustumCulled = false; scene.add(mesh);
    return mesh;
  });

  // A wing is one triangle hinged along the body; each bird has two.
  const wing = new THREE.BufferGeometry();
  wing.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, .35, 1.1, 0, -.15, 0, 0, -.25], 3));
  wing.computeVertexNormals();
  const birds = new THREE.InstancedMesh(wing, new THREE.MeshBasicMaterial({ color: "#3d4347", side: THREE.DoubleSide }), FLOCKS * FLOCK * 2);
  birds.frustumCulled = false; scene.add(birds);

  const drawCars = (cars: Vehicle[]) => {
    const count = Math.min(CARS, cars.length);
    for (let n = 0; n < count; n++) {
      const car = cars[n];
      dummy.position.set(car.x, car.y, car.z); dummy.rotation.set(0, car.heading, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      for (const mesh of parts) mesh.setMatrixAt(n, dummy.matrix);
      parts[0].setColorAt(n, colour.set(PAINT[car.colour % PAINT.length]));
    }
    for (const mesh of parts) { mesh.count = count; mesh.instanceMatrix.needsUpdate = true; }
    parts[0].instanceColor!.needsUpdate = true;
  };

  const drawBirds = (seconds: number, x: number, z: number) => {
    let index = 0;
    for (let flock = 0; flock < FLOCKS; flock++) {
      // Each flock stays over its own patch and is re-used once the player has left it behind.
      const column = Math.round(x / 260) + (flock % 2 ? .5 : -.5), row = Math.round(z / 260) + (flock < 2 ? .5 : -.5);
      const cx = column * 260, cz = row * 260;
      for (let n = 0; n < FLOCK; n++) {
        const turn = seconds * .16 + flock * 1.7 + n * .09, radius = 45 + flock * 9 + (n % 3) * 5;
        const bx = cx + Math.cos(turn) * radius + Math.sin(n * 7.1) * 5, bz = cz + Math.sin(turn) * radius + Math.cos(n * 5.3) * 5;
        const by = 30 + flock * 6 + Math.sin(seconds * .7 + n) * 2.5;
        const flap = Math.sin(seconds * 9 + n * 2.3 + flock) * .55;
        for (const side of [-1, 1]) {
          dummy.position.set(bx, by, bz);
          dummy.rotation.set(0, -turn, side * flap); dummy.scale.set(side, 1, 1); dummy.updateMatrix();
          birds.setMatrixAt(index++, dummy.matrix);
        }
      }
    }
    birds.instanceMatrix.needsUpdate = true;
  };

  return {
    update(life: Life, seconds: number, x: number, z: number) {
      trams.update(life.trams);
      drawCars([...life.moving, ...life.parked]);
      drawBirds(seconds, x, z);
    },
    dispose() { trams.dispose(); }
  };
}
