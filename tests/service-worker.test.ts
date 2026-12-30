import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

describe("service worker deployment scope", () => {
  it.each(["/", "/FrankfurtRacer/"])("installs and serves the shell offline under %s", async root => {
    const events: Record<string, (event: unknown) => void> = {};
    const cache = { addAll: vi.fn(), match: vi.fn(async () => new Response(`<script src="${root}_next/static/test.js"></script>`)) };
    const cachedPage = new Response("offline shell"), match = vi.fn(async () => cachedPage);
    const context = {
      self: {
        location: { href: `https://example.test${root}sw.js`, origin: "https://example.test" },
        addEventListener: (name: string, handler: (event: unknown) => void) => { events[name] = handler; },
        skipWaiting: vi.fn()
      },
      caches: { open: vi.fn(async () => cache), match },
      fetch: vi.fn(async () => { throw new Error("offline"); }), URL, Response, Request, Set
    };
    runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), context);
    let task: Promise<unknown> | undefined;
    events.install({ waitUntil: (promise: Promise<unknown>) => { task = promise; } });
    await task;
    const core = cache.addAll.mock.calls[0][0] as Request[];
    expect(core.map(request => request.url)).toContain(`https://example.test${root}data/frankfurt.json`);
    expect(core.every(request => request.cache === "reload")).toBe(true);
    expect(cache.addAll.mock.calls[1][0]).toEqual([`${root}_next/static/test.js`]);
    events.fetch({ request: { url: `https://example.test${root}?seed=5`, method: "GET", mode: "navigate" },
      respondWith: (promise: Promise<unknown>) => { task = promise; } });
    expect(await task).toBe(cachedPage);
    expect(match).toHaveBeenCalledWith(root);
    const respondWith = vi.fn();
    events.fetch({ request: { url: `https://example.test${root}api/leaderboard`, method: "GET" }, respondWith });
    expect(respondWith).not.toHaveBeenCalled();
  });
});
