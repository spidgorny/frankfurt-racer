import { describe, expect, it, vi } from "vitest";
import { buildGraph } from "@/lib/graph";
import { Snapshot } from "@/lib/model";
import { Cached, TileStore, convertTile, createTileService } from "@/lib/server/osmTiles";
import { tileAt, tileBounds } from "@/lib/tiles";
import { createDrivingGraph, localProjection } from "@/lib/tileWorld";

const x = 17166, y = 11102;
const [west, south, east, north] = tileBounds(x, y);
const lon = (f: number) => west + (east - west) * f, lat = (f: number) => south + (north - south) * f;
const overpass = {
  osm3s: { timestamp_osm_base: "2026-01-01T00:00:00Z" },
  elements: [
    ...[.2, .8, 1.9].map((f, i) => ({ type: "node", id: i + 1, lon: lon(f), lat: lat(.5) })),
    { type: "way", id: 1, nodes: [1, 2, 3], tags: { highway: "residential", name: "Teststraße" } }
  ]
};

describe("live OSM tiles", () => {
  it("finds the tile containing a position", () => {
    expect(tileAt(lon(.5), lat(.5))).toEqual([x, y]);
  });

  it("gives each road segment to exactly one tile and rejects partial responses", () => {
    const tile = convertTile(overpass, x, y);
    expect(tile.roads).toHaveLength(1);
    expect(tile.roads[0].nodes).toEqual(["1", "2"]);
    expect(() => convertTile({ ...overpass, remark: "runtime error: timed out" }, x, y)).toThrow();
  });

  it("asks OpenStreetMap once, then serves the cache even when the upstream fails", async () => {
    const saved = new Map<string, Cached>();
    const store: TileStore = {
      get: async key => saved.get(key) ?? null,
      set: async (key, value) => { saved.set(key, value); }
    };
    let time = 1000;
    const fetcher = vi.fn(async (): Promise<unknown> => overpass);
    const service = createTileService({ store, fetcher, now: () => time, gapMs: 0 });
    const [a, b] = await Promise.all([service(x, y), service(x, y)]);
    expect(a).toEqual(b);
    await service(x, y);
    expect(fetcher).toHaveBeenCalledTimes(1);
    time += 100 * 86400000;
    fetcher.mockRejectedValueOnce(new Error("busy"));
    await expect(service(x, y)).resolves.toEqual(a);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("adds tile streets to a copy of the map, skipping the bundled area", () => {
    const origin: [number, number] = [lon(0), lat(0)];
    const base = buildGraph({ origin, bbox: [origin[0] - .01, origin[1] - .01, origin[0] + .02, origin[1] + .01], nodes: { a: [-500, 0], b: [-450, 0], c: [-400, 0] },
      roads: [{ id: "9", nodes: ["a", "b", "c"], tags: { highway: "residential" } }] } as unknown as Snapshot);
    const edges = base.edges.length;
    const covered = { id: "home", minX: -1000, maxX: -100, minZ: -100, maxZ: 100 };
    const driving = createDrivingGraph(base, origin, [covered], []);
    const [px, pz] = localProjection(origin).local([lon(.5), lat(.5)]);
    expect(driving.graph.open?.([px, pz])).toBeFalsy();
    const tile = convertTile(overpass, x, y);
    const added = driving.merge(tile).edges;
    driving.openTile(x, y);
    expect(added).toHaveLength(1);
    expect(driving.merge(tile).edges).toHaveLength(0);
    expect(driving.graph.open?.([px, pz])).toBe(true);
    expect(driving.graph.open?.([-500, 0])).toBe(true);
    expect(base.edges).toHaveLength(edges);
  });
});
