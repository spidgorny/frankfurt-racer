import { Point } from "./model";

export const TERRAIN_URL = process.env.NEXT_PUBLIC_TERRAIN_URL || "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";

export type Grid = { heights: Float32Array; nx: number; nz: number; minX: number; minZ: number; cell: number };
type Bounds = { minX: number; minZ: number; maxX: number; maxZ: number };

// Terrarium PNGs pack metres into the red, green and blue channels.
export const decodeTerrarium = (r: number, g: number, b: number) => r * 256 + g + b / 256 - 32768;

// Snapshot metres back to Web Mercator pixels, the inverse of the importer's projection.
export function mercatorPixel([x, z]: Point, [lon, lat]: Point, zoom: number): Point {
  const east = lon + x / (111320 * Math.cos(lat * Math.PI / 180)), north = (lat - z / 111320) * Math.PI / 180;
  const size = 256 * 2 ** zoom;
  return [(east + 180) / 360 * size, (1 - Math.asinh(Math.tan(north)) / Math.PI) / 2 * size];
}

export function coveringTiles({ minX, minZ, maxX, maxZ }: Bounds, origin: Point) {
  for (let zoom = 13; ; zoom--) {
    const [left, top] = mercatorPixel([minX, minZ], origin, zoom), [right, bottom] = mercatorPixel([maxX, maxZ], origin, zoom);
    const tiles: [number, number][] = [];
    for (let x = Math.floor((left - 1) / 256); x <= Math.floor((right + 1) / 256); x++)
      for (let y = Math.floor((top - 1) / 256); y <= Math.floor((bottom + 1) / 256); y++) tiles.push([x, y]);
    if (tiles.length <= 16 || zoom === 0) return { zoom, tiles };
  }
}

// Separable window filter that skips unknown (NaN) cells.
function filter(source: Float32Array, nx: number, nz: number, radius: number, combine: (values: number[]) => number) {
  let current = source;
  for (const [stride, length, lines, step] of [[1, nx, nz, nx], [nx, nz, nx, 1]]) {
    const next = new Float32Array(current.length);
    for (let line = 0; line < lines; line++) for (let i = 0; i < length; i++) {
      const at = line * step + i * stride;
      if (Number.isNaN(current[at])) { next[at] = NaN; continue; }
      const values: number[] = [];
      for (let j = Math.max(0, i - radius); j <= Math.min(length - 1, i + radius); j++) {
        const value = current[line * step + j * stride];
        if (!Number.isNaN(value)) values.push(value);
      }
      next[at] = combine(values);
    }
    current = next;
  }
  return current;
}

// Global elevation data includes some rooftops and has river beds or surfaces below the banks.
// Shave narrow bumps, span water from bank to bank, then smooth.
export function bareGround(raw: Float32Array, nx: number, nz: number, water: (i: number) => boolean, radius = 4) {
  const land = raw.map((value, i) => water(i) ? NaN : value);
  const lowered = filter(land, nx, nz, radius, values => Math.min(...values));
  let ground = filter(lowered, nx, nz, radius, values => Math.max(...values));
  for (let missing = true; missing;) {
    const next = ground.slice();
    let filled = false;
    missing = false;
    for (let i = 0; i < ground.length; i++) {
      if (!Number.isNaN(ground[i])) continue;
      let sum = 0, count = 0;
      for (const j of [i % nx ? i - 1 : -1, i % nx < nx - 1 ? i + 1 : -1, i - nx, i + nx])
        if (j >= 0 && j < ground.length && !Number.isNaN(ground[j])) { sum += ground[j]; count++; }
      if (count) { next[i] = sum / count; filled = true; } else missing = true;
    }
    ground = next;
    if (missing && !filled) return raw.slice();
  }
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  return filter(filter(ground, nx, nz, radius, mean), nx, nz, radius, mean);
}

// Bilinear, clamped to the edge. The vertex shader samples the same way.
export function sampleGrid({ heights, nx, nz, minX, minZ, cell }: Grid, x: number, z: number) {
  const u = Math.max(0, Math.min(nx - 1, (x - minX) / cell)), v = Math.max(0, Math.min(nz - 1, (z - minZ) / cell));
  const i = Math.min(nx - 2, Math.floor(u)), j = Math.min(nz - 2, Math.floor(v)), s = u - i, t = v - j;
  const a = heights[j * nx + i], b = heights[j * nx + i + 1], c = heights[(j + 1) * nx + i], d = heights[(j + 1) * nx + i + 1];
  return (a + (b - a) * s) * (1 - t) + (c + (d - c) * s) * t;
}

async function tilePixels(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Elevation tile failed with ${response.status}.`);
  // Colour management would corrupt the encoded heights.
  const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0); image.close();
  return context.getImageData(0, 0, 256, 256).data;
}

const grids = new Map<string, Promise<Grid>>();

async function loadGrid(bounds: Bounds, origin: Point, inWater: (p: Point) => boolean): Promise<Grid> {
  const { zoom, tiles } = coveringTiles(bounds, origin);
  const pixels = new Map(await Promise.all(tiles.map(async ([x, y]) =>
    [`${x},${y}`, await tilePixels(`${TERRAIN_URL}/${zoom}/${x}/${y}.png`)] as const)));
  const at = (x: number, y: number) => {
    const data = pixels.get(`${Math.floor(x / 256)},${Math.floor(y / 256)}`)!;
    const i = ((y & 255) * 256 + (x & 255)) * 4;
    return decodeTerrarium(data[i], data[i + 1], data[i + 2]);
  };
  const { minX, minZ, maxX, maxZ } = bounds, cell = Math.max(10, Math.max(maxX - minX, maxZ - minZ) / 384);
  const nx = Math.ceil((maxX - minX) / cell) + 1, nz = Math.ceil((maxZ - minZ) / cell) + 1;
  const raw = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const [px, py] = mercatorPixel([minX + i * cell, minZ + j * cell], origin, zoom);
    const x = Math.floor(px - .5), y = Math.floor(py - .5), s = px - .5 - x, t = py - .5 - y;
    raw[j * nx + i] = (at(x, y) * (1 - s) + at(x + 1, y) * s) * (1 - t) + (at(x, y + 1) * (1 - s) + at(x + 1, y + 1) * s) * t;
  }
  const heights = bareGround(raw, nx, nz, i => inWater([minX + (i % nx) * cell, minZ + Math.floor(i / nx) * cell]));
  return { heights, nx, nz, minX, minZ, cell };
}

export function streamElevation(key: string, bounds: Bounds, origin: Point, inWater: (p: Point) => boolean) {
  let grid = grids.get(key);
  if (!grid) {
    grid = loadGrid(bounds, origin, inWater);
    grids.set(key, grid);
    grid.catch(() => grids.delete(key));
  }
  return grid;
}
