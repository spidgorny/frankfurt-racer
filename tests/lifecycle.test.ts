import { afterEach, describe, expect, it, vi } from "vitest";
import { buildGraph, generateChallenge } from "../src/lib/graph";
import { grid } from "./fixtures";

const state = vi.hoisted(() => ({ runs: [] as Record<string, unknown>[] }));
vi.mock("../src/lib/server/challenges", () => ({
  resolveChallenge: async (id: string) => {
    const challenge = generateChallenge(grid(), buildGraph(grid()), 42);
    if (challenge.id !== id) throw new Error("Unexpected challenge");
    return challenge;
  }
}));
vi.mock("../src/lib/server/mongo", () => ({
  getDb: async () => ({ collection: () => ({
    insertOne: async (doc: Record<string, unknown>) => { state.runs.push(doc); },
    findOne: async (query: Record<string, unknown>) => state.runs.find(r => r.tokenHash === query.tokenHash && r.status === query.status),
    updateOne: async (query: Record<string, unknown>, update: { $set: object }) => {
      const doc = state.runs.find(r => r.tokenHash === query.tokenHash && r.status === query.status);
      if (!doc) return { modifiedCount: 0 };
      Object.assign(doc, update.$set); delete doc.expiresAt;
      return { modifiedCount: 1 };
    },
    find: (query: Record<string, unknown>) => ({
      sort: () => ({ limit: () => ({ toArray: async () => state.runs
        .filter(r => r.challengeId === query.challengeId && r.status === query.status)
        .sort((a, b) => Number(a.durationMs) - Number(b.durationMs))
        .map(r => ({ nickname: r.nickname, durationMs: r.durationMs, verified: r.verified })) }) })
    })
  }) })
}));
import { POST as start } from "../src/app/api/runs/start/route";
import { POST as finish } from "../src/app/api/runs/finish/route";
import { GET as leaderboard } from "../src/app/api/leaderboard/route";
const request = (path: string, body: unknown) => new Request(`http://localhost${path}`, {
  method: "POST", headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify(body)
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); state.runs.length = 0; });
describe("server run lifecycle with a controlled repository double", () => {
  it("rejects active old-rules runs or missing free-roam distance bounds instead of bypassing validation", async () => {
    vi.stubEnv("MONGODB_URI", "");
    const challengeId = generateChallenge(grid(), buildGraph(grid()), 42).id;
    for (const legacy of ["rules", "minimumDistance"]) {
      const response = await start(request("/api/runs/start", { challengeId, nickname: "Legacy Driver" }));
      expect(response.status).toBe(201);
      const { token } = await response.json();
      const run = state.runs.at(-1)!;
      if (legacy === "rules") run.rules = "arcade-v1"; else delete run.minimumDistance;
      expect((await finish(request("/api/runs/finish", { token, durationMs: 1000, distance: 10, recoveries: 0 }))).status).toBe(409);
      expect(run.status).toBe("started");
    }
  });
  it("keeps two drivers on the same board, records timestamps and refuses replayed finish tokens", async () => {
    vi.stubEnv("MONGODB_URI", ""); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
    const challengeId = generateChallenge(grid(), buildGraph(grid()), 42).id;
    const a = await start(request("/api/runs/start", { challengeId, nickname: "Driver A" }));
    const b = await start(request("/api/runs/start", { challengeId, nickname: "Driver B" }));
    expect(a.status).toBe(201); expect(b.status).toBe(201);
    const tokenA = (await a.json()).token, tokenB = (await b.json()).token;
    expect(tokenA).not.toBe(tokenB); expect(state.runs[0].tokenHash).not.toBe(tokenA);
    expect(state.runs[0].startedAt).toEqual(new Date("2026-12-28T12:00:00Z"));
    vi.setSystemTime(new Date("2026-12-28T12:02:00Z"));
    const payload = (token: string, durationMs: number) => ({ token, durationMs, distance: 1500, recoveries: 0 });
    expect((await finish(request("/api/runs/finish", payload(tokenA, 120000)))).status).toBe(200);
    expect((await finish(request("/api/runs/finish", payload(tokenB, 119000)))).status).toBe(200);
    expect((await finish(request("/api/runs/finish", payload(tokenA, 120000)))).status).toBe(409);
    const response = await leaderboard(new Request(`http://localhost/api/leaderboard?challenge=${challengeId}`));
    const data = await response.json();
    expect(data.scores.map((s: { nickname: string }) => s.nickname)).toEqual(["Driver B", "Driver A"]);
    expect(data.verified).toBe(false); expect(data.scores.every((s: { verified: boolean }) => !s.verified)).toBe(true);
    expect(state.runs[0].finishedAt).toEqual(new Date("2026-12-28T12:02:00Z"));
  });
});
