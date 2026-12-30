import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { TRAM_SECTIONS, TRAM_WIDTH, Tram } from "@/lib/trams";

const TEAL = "#17aab3", GLASS = "#16242b";
const SIDE = TRAM_WIDTH / 2;
// Lengths of the three articulated sections, front first.
const LENGTHS = [10.2, 8.4, 10.2];

function canvasTexture(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  draw(canvas.getContext("2d")!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 4;
  return texture;
}

// One side of a section, at about 100 px per metre.
function livery(length: number, cab: boolean, slogan: string) {
  const width = Math.round(length * 100), height = 290;
  return canvasTexture(width, height, c => {
    const box = (x: number, y: number, w: number, h: number, color: string) => { c.fillStyle = color; c.fillRect(x, y, w, h); };
    const label = (value: string, x: number, y: number, size: number, color: string, max: number) => {
      c.fillStyle = color; c.font = `700 ${size}px Arial, sans-serif`; c.textAlign = "center"; c.textBaseline = "middle";
      c.fillText(value, x, y, max);
    };
    box(0, 0, width, height, TEAL);
    box(20, 22, width - 40, 40, "#f4f2ea");
    box(30, 30, 90, 24, "#d6302b"); box(width - 120, 30, 90, 24, "#d6302b");
    label(slogan, width / 2, 43, 32, "#20262b", width - 280);
    box(14, 78, width - 28, 122, GLASS);
    for (let x = 14; x < width - 14; x += 150) box(x, 78, 6, 122, "#3a4b52");
    for (const at of cab ? [width * .46] : [width * .5]) {
      box(at - 72, 74, 144, 205, TEAL);
      box(at - 64, 82, 60, 188, GLASS); box(at + 4, 82, 60, 188, GLASS);
      label("»", at - 34, 168, 40, "#f2a51c", 40); label("«", at + 34, 168, 40, "#f2a51c", 40);
    }
    const panel = Math.min(230, width * .24);
    for (const x of [width * .16, width * .78]) {
      box(x - panel / 2, 212, panel, 54, "#f4f2ea");
      label("FRANKFURT", x, 232, 30, "#20262b", panel - 16);
      box(x - panel / 2 + 10, 250, panel * .28, 9, "#d6302b"); box(x + panel / 2 - 10 - panel * .28, 250, panel * .28, 9, "#d6302b");
    }
  });
}

function cabFront() {
  return canvasTexture(320, 240, c => {
    c.fillStyle = TEAL; c.fillRect(0, 0, 320, 240);
    c.fillStyle = GLASS; c.fillRect(14, 10, 292, 190);
    c.fillStyle = "#0b0f10"; c.fillRect(34, 18, 252, 58);
    c.fillStyle = "#f2c23a"; c.textBaseline = "middle";
    c.font = "700 44px Arial, sans-serif"; c.fillText("12", 46, 49);
    c.font = "700 24px Arial, sans-serif"; c.fillText("Schwanheim", 112, 35, 166); c.fillText("Rheinlandstraße", 112, 63, 166);
    c.fillStyle = "#f4f2ea"; c.font = "700 22px Arial, sans-serif"; c.textAlign = "center"; c.fillText("265", 160, 220);
    c.fillStyle = "#fff4d0";
    for (const x of [46, 274]) { c.beginPath(); c.arc(x, 220, 13, 0, Math.PI * 2); c.fill(); }
  });
}

const box = (width: number, height: number, length: number, x: number, y: number, z: number, tilt = 0) =>
  new THREE.BoxGeometry(width, height, length).rotateX(tilt).translate(x, y, z);

// Room for every tram near the player.
const CAPACITY = 24;

export function createTrams(scene: THREE.Object3D) {
  const textures: THREE.Texture[] = [], meshes: { mesh: THREE.InstancedMesh; section: number }[] = [];
  const solid = (color: string) => new THREE.MeshStandardMaterial({ color, roughness: .35, metalness: .25 });
  const textured = (map: THREE.Texture) => { textures.push(map); return new THREE.MeshStandardMaterial({ map, roughness: .3, metalness: .15 }); };
  const tealPaint = solid(TEAL), darkPaint = solid("#20292e"), greyPaint = solid("#8f9a9d");
  const sidePaint = textured(livery(9.4, true, "Steig ein!")), middlePaint = textured(livery(8.3, false, "Wir fahren für die Stadt"));
  const frontPaint = textured(cabFront());

  TRAM_SECTIONS.forEach((z, section) => {
    const length = LENGTHS[section], cab = z !== 0, half = length / 2;
    const teal: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [], grey: THREE.BufferGeometry[] = [];
    const ends: THREE.BufferGeometry[] = [], sides: THREE.BufferGeometry[] = [];
    // Side profile of the body; cab ends slope back towards the roof.
    const front = z > 0 ? .7 : 0, back = z < 0 ? .7 : 0;
    const profile = new THREE.Shape([new THREE.Vector2(-half, .45), new THREE.Vector2(half, .45), new THREE.Vector2(half, 1.45),
      new THREE.Vector2(half - front, 3.05), new THREE.Vector2(half - front - (front ? .25 : 0), 3.2),
      new THREE.Vector2(-half + back + (back ? .25 : 0), 3.2), new THREE.Vector2(-half + back, 3.05), new THREE.Vector2(-half, 1.45)]);
    teal.push(new THREE.ExtrudeGeometry(profile, { depth: TRAM_WIDTH, bevelEnabled: false })
      .rotateY(-Math.PI / 2).translate(SIDE, 0, 0));
    const inner = -Math.sign(z) * .35, panel = length - (cab ? .8 : .1);
    for (const side of [-1, 1]) sides.push(new THREE.PlaneGeometry(panel, 2.6)
      .rotateY(side * Math.PI / 2).translate(side * (SIDE + .012), 1.75, inner));
    dark.push(box(TRAM_WIDTH - .3, .35, length - 1.4, 0, .32, 0));
    for (const at of [-.28, .28]) for (const side of [-1, 1])
      dark.push(new THREE.CylinderGeometry(.33, .33, .14, 10).rotateZ(Math.PI / 2).translate(side * .75, .42, at * length));
    grey.push(box(1.7, .3, length * .55, 0, 3.33, 0));
    if (cab) {
      const direction = Math.sign(z), nose = direction * half;
      const tilt = Math.atan2(.7, 1.6), height = Math.hypot(.7, 1.6);
      ends.push(new THREE.PlaneGeometry(TRAM_WIDTH - .08, height).rotateX(-tilt)
        .rotateY(direction > 0 ? 0 : Math.PI).translate(0, 2.26, nose - direction * .33));
      teal.push(box(TRAM_WIDTH - .2, .7, .2, 0, .8, nose));
    } else {
      // Gangway bellows and the pantograph travel with the middle section.
      for (const at of [-4.5, 4.5]) dark.push(box(TRAM_WIDTH - .25, 2.6, .65, 0, 1.75, at));
      dark.push(box(.08, .08, 1.5, 0, 3.9, -.45, -.7), box(.08, .08, 1.5, 0, 4.75, -.45, .7), box(1.6, .06, .12, 0, 5.22, 0),
        box(.9, .1, .9, 0, 3.52, 0));
    }

    const parts: [THREE.BufferGeometry[], THREE.Material][] = [
      [teal, tealPaint], [dark, darkPaint], [grey, greyPaint], [sides, cab ? sidePaint : middlePaint], [ends, frontPaint]];
    for (const [pieces, material] of parts) {
      if (!pieces.length) continue;
      // Extruded and box geometries differ in indexing, which merging can't mix.
      const flat = pieces.map(piece => piece.index ? piece.toNonIndexed() : piece);
      const mesh = new THREE.InstancedMesh(mergeGeometries(flat), material, CAPACITY);
      new Set([...pieces, ...flat]).forEach(piece => piece.dispose());
      mesh.count = 0; mesh.frustumCulled = false;
      scene.add(mesh); meshes.push({ mesh, section });
    }
  });

  const dummy = new THREE.Object3D();
  return {
    update(trams: Tram[]) {
      const count = Math.min(CAPACITY, trams.length);
      for (const { mesh, section } of meshes) {
        for (let i = 0; i < count; i++) {
          const at = trams[i].sections[section];
          dummy.position.set(at.x, at.y, at.z); dummy.rotation.y = at.heading; dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);
        }
        mesh.count = count; mesh.instanceMatrix.needsUpdate = true;
      }
    },
    dispose() { textures.forEach(texture => texture.dispose()); }
  };
}
