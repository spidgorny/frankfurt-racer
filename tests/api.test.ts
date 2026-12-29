import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError, jsonBody, rateLimit, sameOrigin } from "../src/lib/server/http";
import { geocode } from "../src/lib/server/geocoder";
import { finishSchema, nicknameSchema, validateFinish } from "../src/lib/server/scores";
import { GET as search } from "../src/app/api/search/route";
import { GET as board } from "../src/app/api/leaderboard/route";
import { POST as start } from "../src/app/api/runs/start/route";

beforeEach(() => { vi.stubEnv("MONGODB_URI", ""); vi.stubEnv("TACHYON_URL", ""); vi.stubEnv("TRUST_PROXY", "0"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("bounded and explicit server APIs", () => {
  it("rejects cross-origin writes, malformed and oversized JSON and unsafe nicknames", async () => {
    expect(() => sameOrigin(new Request("http://localhost/api", { headers: { origin: "https://other.invalid" } }))).toThrow(HttpError);
    const make = (body: string) => new Request("http://localhost", { method: "POST", headers: { "content-type": "application/json" }, body });
    await expect(jsonBody(make("{"), nicknameSchema)).rejects.toMatchObject({ status: 400 });
    await expect(jsonBody(make(JSON.stringify("a".repeat(5000))), nicknameSchema)).rejects.toMatchObject({ status: 413 });
    expect(nicknameSchema.safeParse("<script>").success).toBe(false);
    expect(nicknameSchema.safeParse("Road Runner").success).toBe(true);
  });
  it("enforces request rates without trusting a client-supplied forwarding header", async () => {
    const req = new Request("http://localhost", { headers: { "x-forwarded-for": "forged" } });
    await rateLimit(req, "test-limit", 2, 100000);
    await rateLimit(req, "test-limit", 2, 100000);
    await expect(rateLimit(req, "test-limit", 2, 100000)).rejects.toMatchObject({ status: 429 });
  });
  it("returns clear unavailable search and leaderboard responses, not fabricated results", async () => {
    expect((await search(new Request("http://localhost/api/search?q=Berlin"))).status).toBe(503);
    expect((await search(new Request("http://localhost/api/search?q=Berlin&url=http://evil.invalid"))).status).toBe(400);
    expect((await board(new Request("http://localhost/api/leaderboard"))).status).toBe(400);
    expect((await start(new Request("http://localhost/api/runs/start", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }))).status).toBe(400);
  });
  it("constrains Tachyon to a fixed origin/path/limit and strips upstream properties", async () => {
    vi.stubEnv("TACHYON_URL", "http://127.0.0.1:8789");
    const mock = vi.fn().mockResolvedValue(Response.json({ features: [{ geometry: { type: "Point", coordinates: [8.68, 50.11] },
      properties: { name: "Frankfurt", country: "Germany", secret: "not forwarded" } }] }));
    vi.stubGlobal("fetch", mock);
    expect(await geocode("Frankfurt")).toEqual([{ name: "Frankfurt", country: "Germany", lon: 8.68, lat: 50.11 }]);
    const url = new URL(String(mock.mock.calls[0][0]));
    expect(url.origin).toBe("http://127.0.0.1:8789"); expect(url.pathname).toBe("/api");
    expect(url.searchParams.get("limit")).toBe("6");
    expect(mock.mock.calls[0][1].redirect).toBe("error");
  });
  it("surfaces provider HTTP errors, malformed shapes and excessive responses", async () => {
    vi.stubEnv("TACHYON_URL", "https://geocoder.invalid");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("down", { status: 502 })));
    await expect(geocode("Frankfurt")).rejects.toMatchObject({ status: 502 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ features: "wrong" })));
    await expect(geocode("Frankfurt")).rejects.toMatchObject({ status: 502 });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("x".repeat(129000))));
    await expect(geocode("Frankfurt")).rejects.toMatchObject({ status: 502 });
  });
});
describe("casual score plausibility, not anti-cheat", () => {
  const input = { token: "a".repeat(43), durationMs: 40000, distance: 1000, recoveries: 0 };
  it("accepts bounded times and rejects impossible speed, wall time and distance", () => {
    expect(finishSchema.safeParse(input).success).toBe(true);
    expect(() => validateFinish({ minimumDistance: 1000 }, input, new Date(0), new Date(41000))).not.toThrow();
    expect(() => validateFinish({ minimumDistance: 1000 }, { ...input, durationMs: 1000 }, new Date(0), new Date(41000))).toThrow();
    expect(() => validateFinish({ minimumDistance: 1000 }, input, new Date(0), new Date(5000))).toThrow();
    expect(() => validateFinish({ minimumDistance: 1000 }, { ...input, distance: 50000 }, new Date(0), new Date(41000))).toThrow();
    expect(() => validateFinish({ minimumDistance: 1000 }, { ...input, distance: 980 }, new Date(0), new Date(41000))).toThrow();
    expect(() => validateFinish({ minimumDistance: 1000 }, { ...input, durationMs: 43000, recoveries: 1 }, new Date(0), new Date(40000))).not.toThrow();
  });
  it("accepts a plausible free-roam shortcut shorter than the reference road route", () => {
    expect(() => validateFinish({ minimumDistance: 500 }, { ...input, distance: 495, durationMs: 20000 },
      new Date(0), new Date(20000))).not.toThrow();
  });
});
