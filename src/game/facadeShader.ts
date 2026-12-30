import * as THREE from "three";

/**
 * Procedural windows, doors and wall materials, drawn in the building shader so no image
 * textures are needed. Each vertex carries `facade` (metres along the wall, metres above ground,
 * wall length, wall height) and `style` (one of STYLE, plus a random seed).
 */
export const STYLE = {
  flat: 0, plaster: 1, brick: 2, sandstone: 3, glass: 4, concrete: 5, blank: 6, church: 7, tiles: 8, plain: 9,
  /** Added to a wall style for a shopfront on the ground floor. */
  shop: 10
};

const GLSL = `
varying vec4 vFacade;
varying vec2 vStyle;
// How much of this pixel is window glass.
float glaze = 0.0;
float hash21(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float box(float x, float from, float to) { return step(from, x) * step(x, to); }
vec3 paintGlass(vec3 sky, float id, float height) {
  vec3 pane = mix(vec3(.035, .07, .1), sky, .18 + .3 * height + .2 * hash21(vec2(id, 7.0)));
  return hash21(vec2(id, 3.0)) > .88 ? mix(pane, vec3(.75, .68, .5), .55) : pane;
}
vec3 facadeColour(vec3 wall) {
  float u = vFacade.x, v = vFacade.y, len = vFacade.z, top = vFacade.w, seed = vStyle.y;
  int style = int(vStyle.x + .5);
  if (style == 0) return wall * (.92 + .14 * hash21(floor(vec2(u, v) * 3.0)));
  if (style == 8) {
    float course = fract(v / .34), tile = floor(u / .3 + floor(v / .34) * .5);
    return wall * (.78 + .3 * course) * (.9 + .2 * hash21(vec2(tile, floor(v / .34))));
  }
  if (style == 9) return wall;
  bool shop = style >= 10;
  if (shop) style -= 10;
  vec3 sky = vec3(.45, .62, .78), colour = wall, trim = mix(wall, vec3(.93, .91, .86), .75);
  float height = clamp(v / max(top, 1.0), 0.0, 1.0);

  if (style == 2) {
    float row = floor(v / .25), brick = floor(u / .5 + mod(row, 2.0) * .5);
    float mortar = max(step(fract(v / .25), .14), step(fract(u / .5 + mod(row, 2.0) * .5), .06));
    colour = mix(wall * (.82 + .32 * hash21(vec2(brick, row))), vec3(.72, .69, .63), mortar * .7);
  } else if (style == 3) {
    float row = floor(v / .55), block = u / 1.3 + mod(row, 2.0) * .5;
    float joint = max(step(fract(v / .55), .07), step(fract(block), .03));
    colour = wall * (.86 + .24 * hash21(vec2(floor(block), row))) * (1.0 - .25 * joint);
  } else {
    colour = wall * (.96 + .08 * hash21(floor(vec2(u, v) * 2.0)));
  }

  // A dark plinth and a light cornice frame the wall; windows and doors are painted over them.
  colour = mix(colour, wall * .55, step(v, .45));
  colour = mix(colour, trim * .95, box(v, top - .28, top) * step(3.0, top));

  if (style == 4) {
    vec2 cell = vec2(floor(u / 1.5), floor(v / 3.6));
    float frame = max(step(mod(u, 1.5), .09), step(mod(v, 3.6), .32));
    colour = paintGlass(mix(sky, wall, .35), hash21(cell) * 99.0, height);
    colour = mix(colour, wall * .75, frame);
    glaze = 1.0 - frame;
    if (v < 3.3) colour = mix(vec3(.05, .09, .12), wall * .6, max(step(mod(u, 3.0), .15), step(3.05, v)));
  } else if (style == 6) {
    float gate = box(u, len * .5 - 1.4, len * .5 + 1.4) * box(v, 0.0, 2.6) * step(4.0, len);
    colour = mix(colour, vec3(.32, .34, .35) * (.85 + .3 * step(.5, fract(v / .22))), gate);
  } else if (style == 7) {
    float n = floor((len - 1.0) / 4.5);
    float x = mod(u - (len - n * 4.5) * .5, 4.5) - 2.25, head = top - 2.6;
    float inBay = step(0.0, n - 1.0) * box(u, (len - n * 4.5) * .5, len - (len - n * 4.5) * .5);
    float arch = max(box(abs(x), 0.0, .8) * box(v, 2.6, head), step(length(vec2(x, v - head)), .8) * step(head, v));
    vec3 stained = .25 + .25 * cos(6.28 * (hash21(floor(vec2(u, v) * 3.0)) + vec3(0.0, .33, .67)));
    colour = mix(colour, mix(stained, vec3(.04, .05, .08), .55), arch * inBay * step(8.0, top));
    float door = box(u, len * .5 - 1.3, len * .5 + 1.3) * box(v, 0.0, 3.2) * step(12.0, len) * step(.6, seed);
    colour = mix(colour, vec3(.22, .13, .08), door);
  } else {
    float bay = style == 1 ? 2.6 : style == 2 ? 2.4 : style == 3 ? 2.2 : 3.0, floorHeight = 3.1;
    float n = floor((len - .5) / bay), margin = (len - n * bay) * .5;
    float column = floor((u - margin) / bay), x = u - margin - column * bay;
    float storey = floor(v / floorHeight), y = v - storey * floorHeight;
    float inBay = step(0.0, column) * step(column, n - 1.0);
    float fits = step((storey + 1.0) * floorHeight, top + .7);
    float wide = style == 1 ? 1.15 : style == 2 ? 1.0 : style == 3 ? 1.05 : 2.2;
    float left = (bay - wide) * .5, sill = .95, lintel = style == 3 ? 2.6 : 2.4;
    float id = hash21(vec2(column + seed * 31.0, storey)) * 99.0;
    bool ground = storey < .5;
    if (style == 5) {
      // Ribbon windows run the length of the wall.
      float ribbon = box(y, 1.05, 2.45) * fits * box(u, .5, len - .5);
      vec3 pane = paintGlass(sky, id, height);
      colour = mix(colour, mix(pane, trim * .8, step(mod(u - margin, 1.5), .08)), ribbon);
      colour = mix(colour, colour * .8, box(y, 2.9, 3.1));
      glaze = ribbon;
    } else {
      float window = box(x, left, left + wide) * box(y, sill, lintel) * inBay * fits;
      float frame = box(x, left - .12, left + wide + .12) * box(y, sill - .1, lintel + .12) * inBay * fits;
      vec3 pane = paintGlass(sky, id, height);
      float bar = max(step(abs(x - bay * .5), .035), step(abs(y - lintel + .42), .035));
      pane = mix(pane, trim, bar);
      pane = mix(pane, trim * .85, step(.8, hash21(vec2(id, 11.0))) * step(lintel - .55, y));
      colour = mix(colour, trim, frame);
      colour = mix(colour, pane, window);
      glaze = window * (1.0 - bar);
      colour = mix(colour, trim * .9, box(x, left - .18, left + wide + .18) * box(y, sill - .2, sill - .08) * inBay * fits);
      if ((style == 1 || style == 3) && seed > .6) {
        float shutter = max(box(x, left - .55, left - .14), box(x, left + wide + .14, left + wide + .55));
        vec3 paint = seed > .8 ? vec3(.13, .26, .2) : vec3(.33, .18, .12);
        colour = mix(colour, paint * (.85 + .3 * step(.5, fract(y / .16))), shutter * box(y, sill, lintel) * inBay * fits);
      }
    }
    if (ground && shop) {
      float glass = box(x, .18, bay - .18) * box(y, .25, 2.65) * inBay;
      glaze = max(glaze, glass);
      vec3 awning = .2 + .3 * cos(6.28 * (seed + vec3(0.0, .33, .67)));
      colour = mix(colour, mix(vec3(.06, .11, .14), sky, .15 + .25 * step(1.9, y + x * .3)), glass);
      colour = mix(colour, vec3(.14, .15, .16), glass * step(abs(x - bay * .5), .04));
      colour = mix(colour, awning, box(y, 2.7, 3.15) * box(u, .2, len - .2) * fits);
    }
    float doorColumn = floor(seed * n);
    if (ground && n >= 1.0 && abs(column - doorColumn) < .5) {
      float surround = box(abs(x - bay * .5), 0.0, .78) * box(v, 0.0, 2.55);
      float leaf = box(abs(x - bay * .5), 0.0, .62) * box(v, 0.0, 2.38);
      vec3 wood = seed > .66 ? vec3(.26, .13, .07) : seed > .33 ? vec3(.09, .19, .2) : vec3(.2, .2, .21);
      vec3 door = wood * (.8 + .4 * step(.5, fract(v / .6)));
      door = mix(door, vec3(.1, .16, .2), box(v, 1.75, 2.2) * box(abs(x - bay * .5), 0.0, .4));
      door = mix(door, vec3(.8, .66, .3), box(x - bay * .5, .34, .46) * box(v, 1.05, 1.15));
      colour = mix(colour, trim, surround);
      colour = mix(colour, door, leaf);
    }
  }
  return colour;
}
`;

/** The colour a wall fades to once windows are too small to draw. */
const AVERAGE = `
vec3 facadeAverage(vec3 wall) {
  int style = int(vStyle.x + .5);
  if (style >= 10) style -= 10;
  if (style == 0 || style == 8 || style == 9 || style == 6) return wall;
  if (style == 4) return mix(wall * .7, vec3(.18, .3, .42), .6);
  return mix(wall, vec3(.2, .27, .32), style == 7 ? .08 : .2);
}
`;

/** Adds facades to a material that already discards hidden buildings. */
export function paintFacades(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.vertexShader = `attribute vec4 facade;\nattribute vec2 style;\nvarying vec4 vFacade;\nvarying vec2 vStyle;\n${shader.vertexShader}`
    .replace("#include <begin_vertex>", "#include <begin_vertex>\nvFacade = facade;\nvStyle = style;");
  shader.fragmentShader = GLSL + AVERAGE + shader.fragmentShader.replace("#include <color_fragment>",
    `#include <color_fragment>
    // Fade to a flat tone before the pattern starts to shimmer.
    float detail = 1.0 - smoothstep(.18, .65, max(fwidth(vFacade.x), fwidth(vFacade.y)));
    diffuseColor.rgb = mix(facadeAverage(diffuseColor.rgb), facadeColour(diffuseColor.rgb), detail);`)
    // Window glass mirrors the sky and glints in the sun.
    .replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>
    roughnessFactor = mix(roughnessFactor, .08, glaze * detail);
    metalnessFactor = mix(metalnessFactor, .55, glaze * detail);`);
}
