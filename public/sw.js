/* Only self-hosted game assets are cached. API responses and scores never are. */
const ROOT = new URL("./", self.location.href).pathname;
const PREFIX = `frankfurt-racer-shell-${encodeURIComponent(ROOT)}-`;
const CACHE = `${PREFIX}sim-v12-audio-map-roads-4`;
const AREAS = `frankfurt-racer-areas-${encodeURIComponent(ROOT)}`, KEPT_AREAS = 6;
const CORE = ["/", "/data/frankfurt.json", "/data/frankfurt-props.json", "/data/frankfurt-lod2.json", "/data/highways.json", "/data/areas.json", "/data/trams.json"]
  .map(path => ROOT + path.slice(1));
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(CORE.map(path => new Request(new URL(path, self.location.origin), { cache: "reload" })));
    const html = await (await cache.match(ROOT)).text();
    const paths = [...html.matchAll(/(?:src|href)="([^"]+\/_next\/static\/[^"]+|\/_next\/static\/[^"]+)"/g)]
      .map(m => new URL(m[1].replaceAll("&amp;", "&"), self.location.origin))
      .filter(url => url.origin === self.location.origin && url.pathname.startsWith(`${ROOT}_next/static/`));
    await cache.addAll([...new Set(paths.map(url => url.pathname))]);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
    for (const client of await self.clients.matchAll()) client.postMessage({ type: "OFFLINE_READY" });
  })());
});
self.addEventListener("message", event => {
  if (event.data?.type === "STATUS") event.source?.postMessage({ type: "OFFLINE_READY" });
});
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  const path = url.pathname.startsWith(ROOT) ? url.pathname.slice(ROOT.length - 1) : "";
  // Keep elevation tiles already seen, so visited cities stay hilly offline.
  if (url.pathname.startsWith("/elevation-tiles-prod/") && event.request.method === "GET") {
    event.respondWith((async () => {
      const cache = await caches.open("frankfurt-racer-terrain"), cached = await cache.match(event.request);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response.ok) await cache.put(event.request, response.clone());
      return response;
    })());
    return;
  }
  // The last few map areas driven stay playable offline.
  if (url.origin === self.location.origin && path.startsWith("/api/areas/") && event.request.method === "GET") {
    event.respondWith((async () => {
      const cache = await caches.open(AREAS);
      try {
        const response = await fetch(event.request);
        if (!response.ok) return (await cache.match(event.request)) || response;
        await cache.delete(event.request);
        await cache.put(event.request, response.clone());
        for (const old of (await cache.keys()).slice(0, -KEPT_AREAS)) await cache.delete(old);
        return response;
      } catch {
        return (await cache.match(event.request)) || Response.error();
      }
    })());
    return;
  }
  if (url.origin !== self.location.origin || !path || event.request.method !== "GET" || path.startsWith("/api/")) return;
  if (event.request.mode === "navigate") {
    // A proxy in front of a stopped server answers with its own error page instead of failing.
    event.respondWith((async () => {
      try {
        const response = await fetch(event.request, { cache: "no-cache" });
        return response.ok || path !== "/" ? response : (await caches.match(ROOT)) || response;
      } catch {
        return (await caches.match(ROOT)) || Response.error();
      }
    })());
    return;
  }
  if (path.startsWith("/_next/static/") || path.startsWith("/data/")) {
    event.respondWith((async () => {
      const cached = await caches.match(event.request);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response.ok) { const cache = await caches.open(CACHE); await cache.put(event.request, response.clone()); }
      return response;
    })());
  }
});
