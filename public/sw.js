/* Only self-hosted game assets are cached. API responses and scores never are. */
const CACHE = "frankfurt-racer-shell-sim-v9-lod2";
const CORE = ["/", "/data/frankfurt.json", "/data/frankfurt-props.json", "/data/frankfurt-lod2.json", "/data/highways.json"];
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(CORE);
    const html = await (await cache.match("/")).text();
    const paths = [...html.matchAll(/(?:src|href)="([^"]+\/_next\/static\/[^"]+|\/_next\/static\/[^"]+)"/g)]
      .map(m => new URL(m[1].replaceAll("&amp;", "&"), self.location.origin))
      .filter(url => url.origin === self.location.origin);
    await cache.addAll([...new Set(paths.map(url => url.pathname))]);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("frankfurt-racer-shell-") && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
    for (const client of await self.clients.matchAll()) client.postMessage({ type: "OFFLINE_READY" });
  })());
});
self.addEventListener("message", event => {
  if (event.data?.type === "STATUS") event.source?.postMessage({ type: "OFFLINE_READY" });
});
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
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
  if (url.origin !== self.location.origin || event.request.method !== "GET" || url.pathname.startsWith("/api/")) return;
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(async () => (await caches.match("/")) || Response.error()));
    return;
  }
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/data/")) {
    event.respondWith((async () => {
      const cached = await caches.match(event.request);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response.ok) { const cache = await caches.open(CACHE); await cache.put(event.request, response.clone()); }
      return response;
    })());
  }
});
