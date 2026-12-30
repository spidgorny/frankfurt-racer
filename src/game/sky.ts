import * as THREE from "three";
import { SUN_DIRECTION } from "./lighting";

export function createSkyDome() {
  const uniforms = {
    time: { value: 0 },
    horizon: { value: new THREE.Color("#c2dfe5") },
    zenith: { value: new THREE.Color("#609bc8") },
    cloudLight: { value: new THREE.Color("#fff8ed") },
    cloudShade: { value: new THREE.Color("#c1d3df") },
    sun: { value: SUN_DIRECTION }
  };
  const material = new THREE.ShaderMaterial({
    uniforms, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    vertexShader: `
      varying vec3 skyDirection;
      void main() {
        skyDirection = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float time;
      uniform vec3 horizon, zenith, cloudLight, cloudShade, sun;
      varying vec3 skyDirection;

      float hash(vec2 p) {
        p = fract(p * vec2(0.1031, 0.11369));
        p += dot(p, p.yx + 19.19);
        return fract(p.x * p.y);
      }
      float noise(vec2 p) {
        vec2 cell = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(cell), hash(cell + vec2(1.0, 0.0)), f.x),
          mix(hash(cell + vec2(0.0, 1.0)), hash(cell + vec2(1.0)), f.x), f.y);
      }
      float cloudNoise(vec2 p) {
        float value = 0.0, amplitude = 0.56;
        mat2 turn = mat2(0.8, -0.6, 0.6, 0.8);
        for (int i = 0; i < 4; i++) {
          value += noise(p) * amplitude;
          p = turn * p * 2.03 + vec2(13.7, 9.2);
          amplitude *= 0.5;
        }
        return value;
      }
      void main() {
        vec3 ray = normalize(skyDirection);
        float elevation = max(ray.y, 0.0);
        vec3 sky = mix(horizon, zenith, pow(elevation, 0.55));
        // Project onto a cloud layer: distant clouds compress toward the horizon.
        vec2 uv = ray.xz / (elevation + 0.22) * 3.2;
        float density = cloudNoise(uv + vec2(time * 0.03, time * 0.008));
        float cover = smoothstep(0.48, 0.68, density) * smoothstep(0.015, 0.13, elevation);
        vec3 cloud = mix(cloudShade, cloudLight, smoothstep(0.46, 0.78, density));
        float facing = max(dot(ray, sun), 0.0);
        sky += vec3(1.0, .72, .42) * pow(facing, 10.0) * .28;
        sky = mix(sky, cloud, cover * 0.94);
        sky += vec3(1.0, .9, .68) * (smoothstep(.9992, .9996, facing) * 3.0 + pow(facing, 300.0) * .7) * (1.0 - cover * .8);
        gl_FragColor = vec4(sky, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1200, 48, 20, 0, Math.PI * 2, 0, Math.PI / 2), material);
  mesh.name = "Hemispherical sky with drifting clouds";
  mesh.frustumCulled = false; mesh.renderOrder = -1000;
  return {
    mesh,
    update(camera: THREE.Camera, frameMs: number, animate: boolean) {
      mesh.position.copy(camera.position);
      if (animate) uniforms.time.value += Math.max(0, Math.min(frameMs, 100)) / 1000;
    }
  };
}
