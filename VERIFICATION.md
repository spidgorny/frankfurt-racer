# Verification record

Date: 2026-12-28. Local macOS, Node 26.15.0, Next.js 16.5.3, Google Chrome
controlled with Playwright. No infrastructure was provisioned or deployed.

## Passed

- Production Next.js build and strict TypeScript check.
- 38 deterministic unit/integration tests: original-node road topology, access,
  one-way/reverse-way rules, disconnected data, separated bridge crossings,
  seeded alternate routes, building heights/parts/holes/collisions, arcade
  driving/finish/recovery, actual snapshot connectivity and collision-clear
  challenge paths, request bounds/rates, geocoder errors, two-driver score
  lifecycle/replay, provider conversion and immutable-import lifecycle.
- Frankfurt source imported from the real Geofabrik Hessen PBF: 5,161 raw road
  nodes, 1,762 road runs, 9,760 building/part objects. Offenbach: 1,768 raw road
  nodes, 514 road runs, 6,182 building/part objects. These counts precede
  collision-clear graph/component filtering.
- Frankfurt desktop Chrome at 1440×1000: real city geometry, explicit nickname,
  local-run fallback when MongoDB is absent, keyboard acceleration, recovery,
  matching start/finish in a second tab using the shared URL, no page exceptions.
- Mobile-sized Chrome at 390×844: layout without horizontal overflow, touch
  controls using real emulated touch events, Offenbach snapshot loaded, visible
  Tachyon-not-configured error rather than invented search results.
- Production service worker: wait for offline installation, disconnect the
  browser context, reload Frankfurt and start a local race successfully.
- Additional-city UI with **explicit synthetic service fixtures**: city search,
  import action, pinned remote snapshot URL, load and reload. This verifies UI
  contracts, **not an actual third city's data or live provider account**.
- A delayed previous city's leaderboard response cannot overwrite the active
  challenge's board. All **6 Playwright browser checks passed** against the
  final production build.
- Mapsource converter tests preserve original road-node topology and a
  multipolygon building's courtyard, reject partial/missing data, hash/pin
  versions, keep provider credentials server-side and handle provider errors.
  Import publication/retrieval, pinned challenge resolution and daily budget
  were checked with a controlled repository double, not a live database.
- Free-roam **drift-v2** regression checks: leave a 3m road, drive between
  building footprints, slide along a wall, turn around at standstill, reverse
  against a one-way marking, retain lateral momentum with the handbrake and
  regain grip after release, respect extract bounds, stay below overhead roads,
  and finish an open-space shortcut without road mileage.
- Score checks use straight-line bounds with the finish-radius allowance;
  legacy active runs, missing distance bounds and old imported-city rule URLs
  are rejected. No old road-only results are mixed into drift boards.
- Updated desktop Chrome checks exercise Space + steering, the visible drift
  indicator and shared new-rule URLs. Mobile checks hold accelerator, steering
  and DRIFT with three real emulated touch points; all five controls fit at
  390px and 320px widths. The user's existing development server on
  `http://127.0.0.1:3000` also passed the desktop driving/drift check.
- Hemispherical sky and drifting procedural clouds rendered in the actual game
  on desktop and mobile-sized Chrome. An isolated real-WebGL shader check
  confirms thousands of sky pixels change as cloud time advances, while
  disabling animation leaves identical pixels. Shader compilation produced no
  console errors. The sky needs no external images and remains in the offline
  build; movement is gated by reduced-motion preferences and tab visibility.
- `npm audit --omit=dev --audit-level=moderate`: no known production dependency
  vulnerabilities reported by the registry on this date.
- Mechanical UI detector: no deterministic findings. Desktop and mobile
  screenshots were inspected; this is not a full accessibility conformance audit.

- **sim-v3** update (the drift-v2 handling notes above are historical; the car no
  longer turns around at a standstill): all 38 tests, typecheck, build and 6
  browser checks passed. A scripted Chrome run that repositions the car confirmed
  see-through buildings, minimap zoom and street names, the finish panel and the
  automatic new start/destination. Without a GPU (SwiftShader) rendering is only
  about 5 fps; on an Apple M3 GPU it holds 60 fps. Gamepad input was not tested
  with hardware.
- **sim-v4** grip tuning: traction control, grippier tyres and a milder
  handbrake, so only the handbrake drifts. 39 unit tests and typecheck passed.
- **sim-v5** river and bridges: steepest mapped road grade fell from 273% to 6%
  in Frankfurt. 41 unit tests, typecheck, build and 6 browser checks passed;
  Chrome screenshots of Main bridges were inspected.

## Defects caught and fixed

- Four building-blocked Frankfurt challenge segments: graph preprocessing now
  removes obstructed centrelines before computing connectivity and routes.
- Initial spawn could choose a one-way exit outside the playable strongly
  connected component: spawn now selects a legal edge inside that component.
- Offline bootstrap incorrectly depended on the second-city snapshot:
  installation now depends only on Frankfurt and its application shell.
- Road surface overlap artifacts and a minimap aspect-ratio crop were corrected.
- Canonical-origin checks now support an explicitly configured reverse-proxy
  origin (`APP_ORIGIN`); portless uses its trusted process-provided URL.
- Stale leaderboard requests and old finish submissions no longer repaint a
  newly selected challenge's online board.
- Mobile touch verification uses real Chrome touch events rather than synthetic
  mouse events on a touch-emulated viewport.

## Blocked / not verified

**The approved plan is not fully verified end-to-end.**

Local Compose MongoDB and Tachyon were subsequently started. The app's search
endpoint returned Frankfurt from the live geocoder, and the leaderboard endpoint
read an empty board from MongoDB after the application created its indexes.
An approved Mapsource API key/account was not supplied. A live additional-city
import, durable snapshot retrieval across server restarts, MongoDB TTL/concurrent
writes, and two independent browsers submitting online scores remain unverified.
The implemented service paths were tested with controlled doubles/fixtures and
visible unavailable-service behavior. No public Overpass instance was substituted
and no paid trial or account was activated.

The concrete provider attempt reviewed Mapsource's hosted Overpass documentation,
terms §7 (downstream ODbL rights), request/response semantics and published
pricing, and implemented a bounded authenticated import and persistence path.
A live request was deliberately not made without an approved key/plan; this
requires explicit operator configuration, not an anonymous fallback.

No physical iOS/Android device, Safari, Firefox, long-session GPU/battery
benchmark, screen-reader audit or production load test was performed.
Real OSM coverage and layered ramps are approximations, not navigation-grade
geometry. The simplified bicycle-model tyre physics are not a rigid-body or
full vehicle simulation.
Anti-cheat guarantees are not claimed; all scores remain **unverified**.

## Re-run

```sh
npm ci
npm test
npm run typecheck
npm run build
npm start
# In another terminal, with the printed game origin:
BASE_URL=http://127.0.0.1:3000 npm run test:browser
```

For live-service completion, configure `.env.local` as documented in README,
restart/rebuild, import a new city through real Tachyon/Mapsource, retain its
snapshot version, reload its shared URL in a second independent browser,
complete runs with two explicit nicknames, and confirm both unverified results
persist across a server restart. Re-test provider quota/errors, MongoDB failure
and Frankfurt offline reload. Do not equate fixture tests with those checks.
