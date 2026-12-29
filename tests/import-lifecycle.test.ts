import { afterEach, describe, expect, it, vi } from "vitest";
import { grid } from "./fixtures";
import { buildGraph, generateChallenge } from "../src/lib/graph";
const state = vi.hoisted(() => ({
  snapshots: new Map<string, Record<string, unknown>>(), buckets: new Map<string, number>(), calls: 0
}));
vi.mock("../src/lib/server/provider", async original => {
  const actual = await original<typeof import("../src/lib/server/provider")>();
  return { ...actual, fetchProvider: async () => {
    state.calls++;
    return { ...grid(), city: "city-aaaaaaaaaaaa", version: "city-aaaaaaaaaaaa-v1-bbbbbbbbbbbb", name: "Synthetic import fixture" };
  } };
});
vi.mock("../src/lib/server/mongo", () => ({
  getDb: async () => ({
    collection: (name: string) => ({
      findOneAndUpdate: async (query: { key: string }) => {
        const count = (state.buckets.get(query.key) ?? 0) + 1; state.buckets.set(query.key, count); return { count };
      },
      updateOne: async (query: { version: string }, update: { $setOnInsert?: Record<string, unknown> }) => {
        if (name === "snapshots" && !state.snapshots.has(query.version)) state.snapshots.set(query.version, update.$setOnInsert!);
        return { modifiedCount: 1 };
      },
      findOne: async (query: { version: string }) => state.snapshots.get(query.version)
    })
  })
}));
import { POST as load } from "../src/app/api/cities/load/route";
import { GET as getSnapshot } from "../src/app/api/snapshots/[version]/route";
import { resolveChallenge } from "../src/lib/server/challenges";
afterEach(() => {
  vi.unstubAllEnvs(); state.snapshots.clear(); state.buckets.clear(); state.calls = 0;
});
describe("import publication and pinned challenge lifecycle with repository doubles", () => {
  it("publishes immutable snapshots, resolves their challenges, and enforces a global daily budget", async () => {
    vi.stubEnv("ENABLE_CITY_IMPORTS", "1"); vi.stubEnv("MAPSOURCE_API_KEY", "fixture");
    vi.stubEnv("MONGODB_URI", "fixture"); vi.stubEnv("CITY_IMPORT_DAILY_LIMIT", "1"); vi.stubEnv("TRUST_PROXY", "0");
    const make = () => new Request("http://localhost/api/cities/load", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ lat: 50.111, lon: 8.681, name: "Synthetic import fixture" })
    });
    const result = await load(make()); expect(result.status).toBe(201);
    const imported = await result.json();
    const response = await getSnapshot(new Request(`http://localhost/api/snapshots/${imported.version}`), {
      params: Promise.resolve({ version: imported.version })
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("immutable");
    const snapshot = await response.json(), challenge = generateChallenge(snapshot, buildGraph(snapshot), 42);
    expect((await resolveChallenge(challenge.id)).id).toBe(challenge.id);
    await expect(resolveChallenge(challenge.id.replace(/sim-v\d+$/, "arcade-v1"))).rejects.toMatchObject({ status: 409 });
    expect((await load(make())).status).toBe(429); expect(state.calls).toBe(1);
    expect(state.snapshots.size).toBe(1);
  });
});
