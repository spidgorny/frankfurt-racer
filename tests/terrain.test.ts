import { describe, expect, it } from "vitest";
import { bareGround, coveringTiles, decodeTerrarium, mercatorPixel, sampleGrid } from "../src/lib/terrain";

const FRANKFURT: [number, number] = [8.681, 50.111];

describe("streamed elevation", () => {
  it("decodes terrarium pixels", () => {
    expect(decodeTerrarium(128, 100, 128)).toBe(100.5);
    expect(decodeTerrarium(127, 246, 0)).toBe(-10);
  });

  it("finds the tiles under a city, anywhere in the world", () => {
    const [px, py] = mercatorPixel([0, 0], FRANKFURT, 13);
    expect([Math.floor(px / 256), Math.floor(py / 256)]).toEqual([4293, 2774]);
    // North is negative z, and Mercator rows count southwards.
    expect(mercatorPixel([0, -500], FRANKFURT, 13)[1]).toBeLessThan(py);
    const bounds = { minX: -1500, minZ: -1400, maxX: 1500, maxZ: 1400 };
    for (const origin of [FRANKFURT, [-43.2, -22.9] as [number, number]]) {
      const { zoom, tiles } = coveringTiles(bounds, origin);
      expect(zoom).toBe(13);
      expect(tiles.length).toBeLessThanOrEqual(4);
    }
    expect(coveringTiles({ minX: -20000, minZ: -20000, maxX: 20000, maxZ: 20000 }, FRANKFURT).tiles.length).toBeLessThanOrEqual(16);
  });

  it("removes rooftop bumps and spans rivers but keeps hills", () => {
    const n = 40, at = (x: number, z: number) => z * n + x;
    // A slope with a 30 m "roof" and a river 8 m below the banks.
    const raw = new Float32Array(n * n).map((_, i) => (i % n) * .5);
    for (let z = 10; z < 13; z++) for (let x = 10; x < 13; x++) raw[at(x, z)] += 30;
    const river = (i: number) => Math.floor(i / n) >= 25 && Math.floor(i / n) < 31;
    for (let i = 0; i < raw.length; i++) if (river(i)) raw[i] -= 8;
    const ground = bareGround(raw, n, n, river);
    expect(ground[at(11, 11)]).toBeCloseTo(5.5, 0);
    expect(ground[at(20, 28)]).toBeCloseTo(10, 0);
    expect(ground[at(30, 5)] - ground[at(10, 5)]).toBeCloseTo(10, 0);
  });

  it("samples between grid points and clamps outside", () => {
    const grid = { heights: new Float32Array([0, 10, 20, 30]), nx: 2, nz: 2, minX: 0, minZ: 0, cell: 10 };
    expect(sampleGrid(grid, 5, 5)).toBe(15);
    expect(sampleGrid(grid, -50, 100)).toBe(20);
  });
});
