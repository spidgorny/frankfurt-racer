import * as THREE from "three";
import { Grid, sampleGrid } from "@/lib/terrain";

const GLSL = `
uniform sampler2D terrainMap;
uniform vec2 terrainOrigin;
uniform float terrainCell;
uniform float terrainBase;
float terrainHeight(vec2 point) {
  ivec2 size = textureSize(terrainMap, 0);
  vec2 uv = clamp((point - terrainOrigin) / terrainCell, vec2(0.0), vec2(size - 1));
  ivec2 i = min(ivec2(uv), size - 2);
  vec2 f = uv - vec2(i);
  return mix(mix(texelFetch(terrainMap, i, 0).r, texelFetch(terrainMap, i + ivec2(1, 0), 0).r, f.x),
    mix(texelFetch(terrainMap, i + ivec2(0, 1), 0).r, texelFetch(terrainMap, i + ivec2(1, 1), 0).r, f.x), f.y);
}
`;

function texture(data: Float32Array, width: number, height: number) {
  const map = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.FloatType);
  map.needsUpdate = true;
  return map;
}

// Lifts everything in the scene onto the ground in the vertex shader. The game itself stays
// flat: the world moves relative to the car, so the camera and collisions need no changes.
export function createDrape(scene: THREE.Scene) {
  const uniforms = {
    terrainMap: { value: texture(new Float32Array(4), 2, 2) }, terrainOrigin: { value: new THREE.Vector2() },
    terrainCell: { value: 1 }, terrainBase: { value: 0 }
  };
  const patched = new WeakSet<THREE.Material>();
  let grid: Grid | null = null, lowest = 0, steep = false;
  const patch = (material: THREE.Material) => {
    if (patched.has(material)) return;
    patched.add(material);
    const original = material.onBeforeCompile, key = `terrain|${material.customProgramCacheKey()}`;
    material.onBeforeCompile = (shader, renderer) => {
      original.call(material, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = GLSL + shader.vertexShader.replace("#include <project_vertex>",
        THREE.ShaderChunk.project_vertex.replace("mvPosition = modelViewMatrix * mvPosition;",
          `vec4 terrainPosition = modelMatrix * mvPosition;
           terrainPosition.y += terrainHeight(terrainPosition.xz) - terrainBase;
           mvPosition = viewMatrix * terrainPosition;`));
    };
    material.customProgramCacheKey = () => key;
    material.needsUpdate = true;
  };
  return {
    use(next: Grid) {
      grid = next;
      let highest = -Infinity; lowest = Infinity;
      for (const h of next.heights) { highest = Math.max(highest, h); lowest = Math.min(lowest, h); }
      // Culling bounds are flat; in hilly cities they would drop visible chunks.
      steep = highest - lowest > 25;
      uniforms.terrainMap.value.dispose();
      uniforms.terrainMap.value = texture(next.heights, next.nx, next.nz);
      uniforms.terrainOrigin.value.set(next.minX, next.minZ);
      uniforms.terrainCell.value = next.cell;
    },
    // Call before each render so lazily built meshes are draped too.
    update(x: number, z: number, farGround: THREE.Object3D, farDepth: number) {
      uniforms.terrainBase.value = grid ? sampleGrid(grid, x, z) : 0;
      farGround.position.y = farDepth + (grid ? lowest - uniforms.terrainBase.value : 0);
      scene.traverse(object => {
        if (object.userData.flat || !(object instanceof THREE.Mesh || object instanceof THREE.Line)) return;
        if (steep) object.frustumCulled = false;
        if (Array.isArray(object.material)) object.material.forEach(patch); else patch(object.material);
      });
    },
    dispose() { uniforms.terrainMap.value.dispose(); }
  };
}
