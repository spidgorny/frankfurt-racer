import { describe, expect, it, vi } from "vitest";
import { buildGraph } from "@/lib/graph";
import { Snapshot } from "@/lib/model";
import { Cached, TileStore, convertTile, createTileService } from "@/lib/server/osmTiles";
import { convertRoutes } from "@/lib/server/tramRoutes";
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

  it("gives a live tile the same details as an imported one", () => {
    let id = 100;
    const elements: object[] = [];
    const node = (fx: number, fy: number, tags?: Record<string, string>) => {
      elements.push({ type: "node", id: ++id, lon: lon(fx), lat: lat(fy), tags });
      return id;
    };
    const way = (points: [number, number][], tags: Record<string, string>, closed = false) => {
      const nodes = points.map(([a, b]) => node(a, b));
      elements.push({ type: "way", id: ++id, nodes: closed ? [...nodes, nodes[0]] : nodes, tags });
      return id;
    };
    // A river reaching past the tile is cut at its edge.
    way([[.5, .1], [1.5, .1], [1.5, .2], [.5, .2]], { natural: "water" }, true);
    way([[.1, .3], [.2, .3], [.2, .4]], { leisure: "park" }, true);
    way([[.3, .3], [.4, .3], [.4, .4]], { amenity: "parking", parking: "underground" }, true);
    way([[.1, .6], [.2, .6]], { railway: "tram" });
    node(.6, .6, { highway: "traffic_signals" });
    node(.7, .7, { amenity: "restaurant", name: "Gasthaus" });
    node(.7, .8, { place: "suburb", name: "Altstadt" });
    node(1.5, .5, { natural: "tree" });
    const tile = convertTile({ ...overpass, elements: [...overpass.elements, ...elements] }, x, y);
    expect(tile.water).toHaveLength(1);
    expect(Math.max(...tile.water![0].outer.map(p => p[0]))).toBeCloseTo(east, 6);
    expect(tile.green).toHaveLength(1);
    expect(tile.parking).toHaveLength(0);
    expect(tile.tram).toHaveLength(1);
    expect(tile.objects!.map(o => o[0])).toEqual(["signal"]);
    expect(tile.places!.map(p => p[3])).toEqual(["Gasthaus"]);
    expect(tile.districts!.map(d => d[0])).toEqual(["Altstadt"]);
  });

  it("turns tram route relations into drivable lines with their stops", () => {
    const route = convertRoutes([
      { type: "node", id: 1, lon: 8.0, lat: 50 }, { type: "node", id: 2, lon: 8.01, lat: 50 },
      { type: "node", id: 3, lon: 8.02, lat: 50 },
      { type: "node", id: 4, lon: 8.0, lat: 50, tags: { name: "A" } },
      { type: "node", id: 5, lon: 8.02, lat: 50, tags: { name: "B" } },
      // Mapped against the direction of travel, so both ways need turning.
      { type: "way", id: 10, nodes: [2, 1], tags: { railway: "tram" } },
      { type: "way", id: 11, nodes: [3, 2], tags: { railway: "tram" } },
      { type: "relation", id: 20, tags: { route: "tram", ref: "7" }, members: [
        { type: "node", ref: 4, role: "stop" }, { type: "way", ref: 10, role: "" }, { type: "way", ref: 11, role: "" },
        { type: "node", ref: 5, role: "stop" }
      ] }
    ]).routes[0];
    expect(route.line.map(p => p[0])).toEqual([8.0, 8.01, 8.02]);
    expect(route.stops.map(s => s[1])).toEqual(["A", "B"]);
    expect(route.to).toBe("B");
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
