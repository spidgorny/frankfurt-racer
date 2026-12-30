import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
describe("deployment paths", () => {
  it("uses root paths and server features in the normal build", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", ""); vi.stubEnv("NEXT_PUBLIC_STATIC_EXPORT", "");
    const runtime = await import("../src/lib/runtime");
    expect(runtime.STATIC_SITE).toBe(false);
    expect(runtime.assetPath("/data/frankfurt.json")).toBe("/data/frankfurt.json");
  });
  it("prefixes snapshots, service worker and links for a project Pages site", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/FrankfurtRacer"); vi.stubEnv("NEXT_PUBLIC_STATIC_EXPORT", "true");
    const runtime = await import("../src/lib/runtime");
    expect(runtime.STATIC_SITE).toBe(true);
    expect(runtime.assetPath("/")).toBe("/FrankfurtRacer/");
    expect(runtime.assetPath("/sw.js")).toBe("/FrankfurtRacer/sw.js");
    expect(runtime.assetPath("/data/frankfurt.json")).toBe("/FrankfurtRacer/data/frankfurt.json");
  });
});
