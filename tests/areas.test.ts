import { describe, expect, it } from "vitest";
import { MapTile, areaAt, areaId, areaTiles, assembleArea, parseAreaId } from "@/lib/areas";
import { snapshotSchema } from "@/lib/model";
import { buildWorld, Highways } from "@/lib/region";
import { loadArea } from "@/lib/server/mapTiles";
import { tileBounds } from "@/lib/tiles";

const x = 17174, y = 11100;
// One west-east street through each tile row, shared end nodes joining neighbouring tiles.
function tile(tx: number, ty: number, release = "a"): MapTile {
  const [west, south, east, north] = tileBounds(tx, ty), lat = (south + north) / 2;
  const id = (column: number) => String(ty * 100000 + column);
  return {
    x: tx, y: ty, release, timestamp: "2026-01-01T00:00:00Z",
    nodes: { [id(tx)]: [west, lat], [id(tx + 1)]: [east, lat] },
    roads: [{ id: String(ty), nodes: [id(tx), id(tx + 1)], tags: { highway: "residential", name: "Teststraße" } }],
    buildings: []
  };
}
const tiles = areaTiles(x, y).map(([tx, ty]) => tile(tx, ty));

describe("streamed map areas", () => {
  it("centres an area on the nearest tile corner and rejects unsupported coordinates", () => {
    const [west, south, east, north] = tileBounds(x, y), width = east - west, height = north - south;
    expect(areaAt(west + width * .1, north - height * .1)).toEqual([x, y]);
    expect(areaAt(east - width * .1, south + height * .1)).toEqual([x + 1, y + 1]);
    for (const [lon, lat] of [[NaN, 50], [8, 90], [181, 50]])
      expect(() => areaAt(lon, lat)).toThrow("outside the supported");
  });
  it("accepts only well formed area ids", () => {
    expect(parseAreaId(areaId(x, y))).toEqual([x, y]);
    for (const id of ["frankfurt", "at-1-1", "at-99999-1", "at-17174-11100-x"]) expect(parseAreaId(id)).toBeNull();
  });

  it("assembles the same valid snapshot whatever order tiles arrive in", () => {
    const { snapshot } = assembleArea(x, y, "0123456789ab", tiles);
    expect(assembleArea(x, y, "0123456789ab", [...tiles].reverse()).snapshot).toEqual(snapshot);
    expect(() => snapshotSchema.parse(snapshot)).not.toThrow();
    expect(snapshot.roads).toHaveLength(16);
  });

  it("changes version only when a tile's content changes", async () => {
    const load = (release: string) => loadArea(x, y, [async (tx, ty) => tile(tx, ty, tx === x ? release : "a")]);
    const [first, again, changed] = await Promise.all([load("a"), load("a"), load("b")]);
    expect(again.snapshot.version).toBe(first.snapshot.version);
    expect(changed.snapshot.version).not.toBe(first.snapshot.version);
  });

  it("falls through to the next tile source", async () => {
    const area = await loadArea(x, y, [async () => null, async (tx, ty) => tile(tx, ty)]);
    expect(area.snapshot.roads).toHaveLength(16);
    await expect(loadArea(x, y, [async () => null])).rejects.toThrow();
  });

  it("opens an area as home inside the region and not far outside it", () => {
    const { snapshot } = assembleArea(x, y, "0123456789ab", tiles);
    const region: Highways = {
      sha256: "", timestamp: "", origin: snapshot.origin, cities: {}, nodes: {}, roads: [], junctions: {},
      places: [], water: [], forests: []
    };
    expect(buildWorld(snapshot, region, () => false)?.rects.map(r => r.id)).toEqual([snapshot.city]);
    expect(buildWorld({ ...snapshot, bbox: [2, 48, 2.1, 48.1] }, region, () => false)).toBeNull();
  });
});
