import * as THREE from "three";

export const SUN_DIRECTION = new THREE.Vector3(-.55, .68, .48).normalize();
// Half-width of the ground covered by the shadow map, in metres.
const REACH = 90;

/** The sky, ground and sun as seen by glossy surfaces. */
function environment(renderer: THREE.WebGLRenderer) {
  const geometry = new THREE.SphereGeometry(10, 32, 16);
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide, uniforms: { sun: { value: SUN_DIRECTION } },
    vertexShader: `varying vec3 direction;
      void main() { direction = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 sun; varying vec3 direction;
      void main() {
        vec3 ray = normalize(direction);
        vec3 sky = mix(vec3(.72, .83, .88), vec3(.22, .42, .72), pow(max(ray.y, 0.0), .55));
        vec3 colour = mix(vec3(.2, .22, .18), sky, smoothstep(-.08, .04, ray.y));
        // A dark band of far-off buildings gives reflections something to break against.
        colour *= 1.0 - .35 * smoothstep(.22, .0, abs(ray.y - .06));
        colour += vec3(1.0, .86, .62) * pow(max(dot(ray, sun), 0.0), 220.0) * 9.0;
        gl_FragColor = vec4(colour, 1.0);
      }`
  });
  const scene = new THREE.Scene(); scene.add(new THREE.Mesh(geometry, material));
  const generator = new THREE.PMREMGenerator(renderer), target = generator.fromScene(scene, .02);
  generator.dispose(); geometry.dispose(); material.dispose();
  return target;
}

export function createLighting(renderer: THREE.WebGLRenderer, scene: THREE.Scene, compact: boolean) {
  const reflections = environment(renderer);
  scene.environment = reflections.texture; scene.environmentIntensity = .55;
  // A near-neutral fill keeps shaded ground from turning blue.
  scene.add(new THREE.HemisphereLight("#f6f3ee", "#a8987c", 1.35));
  const sun = new THREE.DirectionalLight("#ffdcaa", 3.4);
  const size = compact ? 1024 : 2048;
  sun.castShadow = true; sun.shadow.mapSize.set(size, size);
  Object.assign(sun.shadow.camera, { left: -REACH, right: REACH, top: REACH, bottom: -REACH, near: 1, far: 700 });
  sun.shadow.bias = -.0004; sun.shadow.normalBias = .5;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  scene.add(sun, sun.target);
  const view = new THREE.Matrix4().lookAt(SUN_DIRECTION, new THREE.Vector3(), THREE.Object3D.DEFAULT_UP);
  const inverse = view.clone().invert(), centre = new THREE.Vector3(), texel = REACH * 2 / size;
  let frame = 0;
  return {
    /** `x`, `z` is the middle of the shadowed area. */
    update(x: number, y: number, z: number, shadows: boolean) {
      sun.castShadow = shadows;
      // Move in whole shadow texels so edges don't crawl.
      centre.set(x, y, z).applyMatrix4(inverse);
      centre.x = Math.round(centre.x / texel) * texel; centre.y = Math.round(centre.y / texel) * texel;
      centre.applyMatrix4(view);
      sun.target.position.copy(centre);
      sun.position.copy(centre).addScaledVector(SUN_DIRECTION, 350);
      // Meshes stream in all the time.
      if (frame++ % 30) return;
      scene.traverse(object => {
        if (!(object instanceof THREE.Mesh) || Array.isArray(object.material)) return;
        const lit = object.material instanceof THREE.MeshStandardMaterial;
        object.receiveShadow = lit;
        object.castShadow = lit && !object.material.transparent && !object.userData.ground && !object.userData.flat;
      });
    },
    dispose() { reflections.dispose(); sun.dispose(); }
  };
}
