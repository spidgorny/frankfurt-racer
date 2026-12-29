import { afterEach, describe, expect, it, vi } from "vitest";
import { convertProvider, fetchProvider, providerQuery } from "../src/lib/server/provider";
import { grid } from "./fixtures";
import { buildGraph, generateChallenge } from "../src/lib/graph";
import { POST as load } from "../src/app/api/cities/load/route";
const location = { lat: 50.111, lon: 8.681, name: "Provider Test City" };
function rawData() {
  const source = grid(), ids = new Map(Object.keys(source.nodes).map((id, i) => [id, i + 1]));
  const elements: Record<string, unknown>[] = Object.entries(source.nodes).map(([id, p]) => ({
    type: "node", id: ids.get(id), lon: location.lon + p[0] / (111320 * Math.cos(location.lat * Math.PI / 180)),
    lat: location.lat - p[1] / 111320
  }));
  let way = 100;
  for (const r of source.roads) for (let i = 1; i < r.nodes.length; i++) elements.push({
    type: "way", id: way++, nodes: [ids.get(r.nodes[i - 1]), ids.get(r.nodes[i])], tags: r.tags
  });
  const ring = (id: number, x: number, z: number, size: number) => {
    const points = [[x, z], [x + size, z], [x + size, z + size], [x, z + size]];
    points.forEach((p, i) => elements.push({
      type: "node", id: id + i, lon: location.lon + p[0] / (111320 * Math.cos(location.lat * Math.PI / 180)),
      lat: location.lat - p[1] / 111320
    }));
    return [id, id + 1, id + 2, id + 3, id];
  };
  elements.push({ type: "way", id: 501, nodes: ring(1000, 40, 40, 70) });
  elements.push({ type: "way", id: 502, nodes: ring(1010, 60, 60, 20) });
  elements.push({ type: "relation", id: 500, tags: { type: "multipolygon", building: "yes", height: "28", "roof:shape": "hipped" },
    members: [{ type: "way", ref: 501, role: "outer" }, { type: "way", ref: 502, role: "inner" }] });
  return { version: .6, generator: "test fixture", osm3s: { timestamp_osm_base: "2026-12-27T21:21:36Z" }, elements };
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("authenticated additional-city provider pipeline", () => {
  it("preserves topology and multipolygon holes and pins exact provider bytes", () => {
    const raw = JSON.stringify(rawData()), a = convertProvider(raw, location), b = convertProvider(raw, location);
    expect(a.version).toBe(b.version); expect(a.provenance.license).toBe("ODbL-1.0");
    expect(a.buildings).toHaveLength(1); expect(a.buildings[0].polygons[0].holes).toHaveLength(1);
    expect(a.buildings[0].tags["roof:shape"]).toBe("hipped");
    const graph = buildGraph(a); expect(generateChallenge(a, graph, 42).shortest).toBeGreaterThan(600);
    const changed = rawData(); changed.osm3s.timestamp_osm_base = "2026-12-28T21:21:36Z";
    expect(convertProvider(JSON.stringify(changed), location).version).not.toBe(a.version);
    expect(providerQuery(location)).toContain("(._;>;);out body;");
    expect(providerQuery(location)).not.toContain(location.name);
  });
  it("rejects partial results and missing referenced road nodes instead of inventing topology", () => {
    expect(() => convertProvider(JSON.stringify({ ...rawData(), remark: "runtime error: timeout" }), location)).toThrow("partial/failed");
    const raw = rawData(); raw.elements.shift();
    expect(() => convertProvider(JSON.stringify(raw), location)).toThrow("omitted referenced road nodes");
    expect(() => convertProvider("not JSON", location)).toThrow("invalid JSON");
  });
  it("never contacts a public Overpass instance or spends provider quota without explicit configuration", async () => {
    vi.stubEnv("ENABLE_CITY_IMPORTS", "0");
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await expect(fetchProvider(location)).rejects.toMatchObject({ status: 503 });
    const response = await load(new Request("http://localhost/api/cities/load", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(location)
    }));
    expect(response.status).toBe(503); expect(fetch).not.toHaveBeenCalled();
  });
  it("uses only the documented authenticated provider endpoint and handles quota failures", async () => {
    vi.stubEnv("ENABLE_CITY_IMPORTS", "1"); vi.stubEnv("MAPSOURCE_API_KEY", "fixture-key"); vi.stubEnv("MONGODB_URI", "fixture-only");
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(rawData())));
    vi.stubGlobal("fetch", fetch);
    expect((await fetchProvider(location)).city).toMatch(/^city-/);
    expect(fetch.mock.calls[0][0]).toBe("https://api.mapsource.io/interpreter");
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer fixture-key");
    expect(fetch.mock.calls[0][1].redirect).toBe("error");
    fetch.mockResolvedValue(new Response("quota", { status: 429 }));
    await expect(fetchProvider(location)).rejects.toMatchObject({ status: 502 });
  });
});
