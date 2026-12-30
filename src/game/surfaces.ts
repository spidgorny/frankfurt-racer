import * as THREE from "three";

export type SurfaceKind = "asphalt" | "sett" | "cobble" | "paving" | "concrete" | "gravel" | "dirt" | "grass" | "pavement" | "yard";
export const SURFACE_SIZE = 256;

/** The look of an OSM `surface` value; untagged streets are asphalt. */
export function roadSurface(surface: string): SurfaceKind {
  if (surface === "sett" || surface === "cobblestone") return "sett";
  if (surface === "unhewn_cobblestone") return "cobble";
  if (surface === "paving_stones") return "paving";
  if (surface.startsWith("concrete")) return "concrete";
  if (["compacted", "fine_gravel", "gravel", "pebblestone", "unpaved"].includes(surface)) return "gravel";
  if (["ground", "dirt", "earth", "mud", "sand"].includes(surface)) return "dirt";
  return surface === "grass" || surface === "grass_paver" ? "grass" : "asphalt";
}

// Metres covered by one repeat of each texture.
const METRES: Record<SurfaceKind, number> = {
  asphalt: 8, sett: 3, cobble: 3.2, paving: 3.2, concrete: 8, gravel: 3, dirt: 6, grass: 6, pavement: 3, yard: 7
};

type Rgb = [number, number, number];

function hash(x: number, y: number, seed: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth noise in 0..1 that repeats with the texture; `u` and `v` run from 0 to 1. */
function noise(u: number, v: number, cells: number, seed: number) {
  const x = u * cells, y = v * cells, ix = Math.floor(x), iy = Math.floor(y);
  const fx = (x - ix) ** 2 * (3 - 2 * (x - ix)), fy = (y - iy) ** 2 * (3 - 2 * (y - iy));
  const at = (a: number, b: number) => hash((a % cells + cells) % cells, (b % cells + cells) % cells, seed);
  const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * fx;
  const bottom = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * fx;
  return top + (bottom - top) * fy;
}

const grain = (x: number, y: number, seed: number) => hash(x, y, seed) - .5;

/** Rows of laid stones with dark joints; alternate rows are offset. Columns and rows must be whole and rows even. */
function laid(u: number, v: number, columns: number, rows: number, joint: number, seed: number) {
  const row = Math.floor(v * rows), x = u * columns + (row % 2) * .5;
  const column = Math.floor(x) % columns, fx = x - Math.floor(x), fy = v * rows - row;
  const edge = Math.min(fx / columns, (1 - fx) / columns, fy / rows, (1 - fy) / rows);
  return { stone: hash(column, row, seed), joint: edge < joint, edge };
}

/** Irregular rounded stones: distance to the nearest two of a jittered grid of centres. */
function pebbles(u: number, v: number, cells: number, seed: number) {
  const x = u * cells, y = v * cells, ix = Math.floor(x), iy = Math.floor(y);
  let first = 9, second = 9, id = 0;
  for (let a = ix - 1; a <= ix + 1; a++) for (let b = iy - 1; b <= iy + 1; b++) {
    const wa = (a + cells) % cells, wb = (b + cells) % cells;
    const d = Math.hypot(a + .2 + hash(wa, wb, seed) * .6 - x, b + .2 + hash(wa, wb, seed + 1) * .6 - y);
    if (d < first) { second = first; first = d; id = hash(wa, wb, seed + 2); } else second = Math.min(second, d);
  }
  return { stone: id, gap: second - first, centre: first };
}

// Each returns a tint relative to the surface's base colour, around 1.
const SHADES: Record<SurfaceKind, (u: number, v: number, x: number, y: number) => number | Rgb> = {
  asphalt(u, v, x, y) {
    const speck = hash(x, y, 3), crack = Math.abs(noise(u, v, 6, 5) + noise(u, v, 17, 6) * .35 - .68);
    return 1 + grain(x, y, 1) * .3 + grain(x >> 1, y >> 1, 2) * .24 + (noise(u, v, 4, 4) - .5) * .34
      + (noise(u, v, 40, 8) - .5) * .24 + (speck > .97 ? .42 : 0) - (crack < .008 && noise(u, v, 3, 7) > .52 ? .4 : 0);
  },
  sett(u, v, x, y) {
    const s = laid(u, v, 10, 14, .0055, 11);
    return s.joint ? .45 + grain(x, y, 12) * .2
      : .94 + s.stone * .3 + Math.min(.08, s.edge * 4) + grain(x, y, 13) * .16;
  },
  cobble(u, v, x, y) {
    const p = pebbles(u, v, 11, 21);
    return p.gap < .09 ? .58 + grain(x, y, 22) * .22
      : .88 + p.stone * .42 - p.centre * .22 + grain(x, y, 23) * .14;
  },
  paving(u, v, x, y) {
    const s = laid(u, v, 6, 12, .004, 31);
    return s.joint ? .5 : .96 + (s.stone - .5) * .42 + grain(x, y, 32) * .16;
  },
  concrete(u, v, x, y) {
    const slab = Math.min(u % .5, v % .5) < .006;
    return (slab ? .74 : 1) + (noise(u, v, 8, 41) - .5) * .14 + (noise(u, v, 32, 42) - .5) * .1 + grain(x, y, 43) * .1;
  },
  gravel(u, v, x, y) {
    const p = pebbles(u, v, 36, 51);
    return .8 + p.stone * .42 - p.centre * .12 + grain(x, y, 52) * .2;
  },
  dirt(u, v, x, y) {
    const p = pebbles(u, v, 24, 61), stone = p.stone > .88 && p.centre < .32;
    return (stone ? 1.3 : 1) + (noise(u, v, 5, 62) - .5) * .36 + (noise(u, v, 20, 63) - .5) * .2 + grain(x, y, 64) * .16;
  },
  grass(u, v, x, y) {
    const clump = noise(u, v, 9, 71) - .5, tuft = noise(u, v, 36, 72) - .5;
    const blade = noise(u, v, 128, 73) - .5 + grain(x, y >> 2, 74) * .7;
    const light = 1 + clump * .3 + tuft * .3 + blade * .42, dry = noise(u, v, 4, 75) - .5;
    const flower = hash(x >> 1, y >> 1, 76) > .9975;
    return flower ? [1.7, 1.55, 1.25] : [light * (1 + dry * .26), light, light * (1 - dry * .3)];
  },
  pavement(u, v, x, y) {
    const s = laid(u, v, 6, 6, .004, 81);
    return s.joint ? .58 : 1 + (s.stone - .5) * .26 + grain(x, y, 82) * .14;
  },
  yard(u, v, x, y) {
    const p = pebbles(u, v, 40, 91);
    return 1 + (noise(u, v, 6, 92) - .5) * .16 + (noise(u, v, 24, 93) - .5) * .1 + (p.stone - .5) * .1 + grain(x, y, 94) * .1;
  }
};

/** RGBA texels where 128 keeps the base colour, 255 nearly doubles it. */
export function surfacePixels(kind: SurfaceKind, size = SURFACE_SIZE) {
  const data = new Uint8Array(size * size * 4), values = new Float32Array(size * size * 3), sum = [0, 0, 0];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const shade = SHADES[kind](x / size, y / size, x, y);
    for (let c = 0; c < 3; c++) {
      const value = typeof shade === "number" ? shade : shade[c];
      values[(y * size + x) * 3 + c] = value; sum[c] += value;
    }
  }
  // Normalised so textures add detail without changing the city's colours.
  for (let i = 0; i < size * size; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.max(0, Math.min(255, Math.round(values[i * 3 + c] * size * size / sum[c] * 128)));
    data[i * 4 + 3] = 255;
  }
  return data;
}

const textures = new Map<SurfaceKind, THREE.DataTexture>();
function surfaceTexture(kind: SurfaceKind) {
  let map = textures.get(kind);
  if (!map) {
    map = new THREE.DataTexture(surfacePixels(kind), SURFACE_SIZE, SURFACE_SIZE);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.magFilter = THREE.LinearFilter; map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = true; map.anisotropy = 8; map.needsUpdate = true;
    textures.set(kind, map);
  }
  return map;
}

/** Frees the GPU copies; a later renderer uploads them again. */
export const disposeSurfaces = () => textures.forEach(texture => texture.dispose());

const sample = (kind: SurfaceKind) => `(texture2D(${kind}Map, vSurface / ${METRES[kind].toFixed(2)}).rgb * 1.9922)`;

/**
 * Adds surface detail by world position, so it needs no UVs and runs seamlessly across pieces.
 * "land" is the painted city ground: green becomes grass, grey and red paint asphalt, the rest open ground.
 */
export function texturize<T extends THREE.Material>(material: T, kind: SurfaceKind | "land"): T {
  const kinds: SurfaceKind[] = kind === "land" ? ["yard", "asphalt", "grass"] : [kind];
  const detail = kind !== "land" ? `vec3 detail = ${sample(kind)};` : `
    float grassy = smoothstep(1.4, 1.6, diffuseColor.g / max(diffuseColor.r, .001));
    float paved = max(step(diffuseColor.g * 1.02, diffuseColor.b), step(diffuseColor.g * 1.2, diffuseColor.r));
    vec3 detail = mix(mix(${sample("yard")}, ${sample("asphalt")}, paved), ${sample("grass")}, grassy);`;
  // Broad patches hide the repetition; lawns also drift between fresh and dry.
  const patches = `
    float broad = texture2D(dirtMap, vSurface / 83.0).g + texture2D(dirtMap, vSurface.yx / 29.0).g - 1.0;
    detail *= 1.0 + broad * ${kind === "grass" || kind === "land" ? ".3" : ".2"};`;
  material.onBeforeCompile = shader => {
    for (const k of new Set<SurfaceKind>([...kinds, "dirt"])) shader.uniforms[`${k}Map`] = { value: surfaceTexture(k) };
    shader.vertexShader = "varying vec2 vSurface;\n" + shader.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
      vec4 surfacePoint = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        surfacePoint = instanceMatrix * surfacePoint;
      #endif
      vSurface = (modelMatrix * surfacePoint).xz;`);
    const uniforms = [...new Set<SurfaceKind>([...kinds, "dirt"])].map(k => `uniform sampler2D ${k}Map;`).join("\n");
    shader.fragmentShader = `varying vec2 vSurface;\n${uniforms}\n` + shader.fragmentShader.replace("#include <color_fragment>",
      `#include <color_fragment>\n{ ${detail}${patches}\n diffuseColor.rgb *= detail; }`);
  };
  material.customProgramCacheKey = () => `surface-${kind}`;
  return material;
}
