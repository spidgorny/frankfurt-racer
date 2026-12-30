# Frankfurt Racer

A third-person browser time trial on real OpenStreetMap roads and building footprints.
One shared start and destination, multiple possible routes, no real-time opponents.
Next.js manages the server; Three.js renders the procedural city. No map tiles are
used in the 3D world. No proprietary models, Cesium, public Overpass backend, or
external fonts are used.

![Driving toward the Alte Brücke over the Main](docs/screenshots/alte-bruecke.jpg)

| Mainkai riverfront | Zeil |
|---|---|
| ![Mainkai along the river](docs/screenshots/mainkai.jpg) | ![Zeil city street](docs/screenshots/zeil.jpg) |

<img src="docs/screenshots/mobile.jpg" alt="Mobile view with touch controls" width="300">

Screenshots are from the Frankfurt challenge. Map data ©
[OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL);
roofs © HVBG LoD2 (dl-de/by-2-0); elevation from Mapzen Terrain Tiles.

A hemispherical sky dome follows the camera, with soft procedural clouds moving
in a steady wind. It uses one shader pass without downloaded textures or weather
services. Cloud movement pauses in hidden tabs and for reduced-motion preferences.

A low sun casts soft real-time shadows, and glass, water, cars and trams reflect a
generated sky. Setting Quality to "low" turns the shadows off; adaptive quality also
drops them once it has lowered the resolution to its minimum.

## Run locally

Node.js 22.24+ (Node 26 used during development):

```sh
npm ci
npm run build
npm start
```

Open the address printed by Next.js. For development, `npm run dev`. Optional
[portless](https://github.com/vercel-labs/portless) gives a stable named URL:
`portless frankfurt-racer npm run start`. The preview created during implementation
uses `http://frankfurt-racer.localhost:1355`.

No environment variables are needed to race locally. Optional integrations:

```sh
cp .env.example .env.local
```

- `MONGODB_URI`: your independently hosted MongoDB connection string.
- `MONGODB_DATABASE`: defaults to `frankfurt_racer`.
- `APP_ORIGIN`: canonical browser origin behind a reverse proxy, including scheme
  and nonstandard port. Local portless supplies `PORTLESS_URL` automatically.
- `TACHYON_URL`: a **fixed trusted deployment** of Tachyon, e.g.
  `http://127.0.0.1:8789`. The server appends `/api`.
- `TACHYON_TOKEN`: optional bearer credential for your geocoder reverse proxy.
- `TRUST_PROXY=1`: **only** behind a trusted proxy that overwrites
  `x-forwarded-for`; otherwise leave `0`.

All credentials are server-only. Restart/rebuild Next.js after configuring.
Nothing in this repository provisions cloud resources.

### GitHub Pages (no MongoDB or server)

Pages serves static files; it cannot run Next.js APIs, MongoDB, Tachyon or live
OSM imports. The **static edition** keeps driving, sound, bundled cities,
regional roads, trams, map route picking, share links and device-local times.
Global city search, arbitrary spawns, live map tiles and the online leaderboard
are disabled explicitly. Share links work between static editions with the same
bundled snapshots; server-only area links show an unsupported-city message.
Terrain elevation still comes from the configured public terrain endpoint and
falls back to a flat map when unavailable.

To prepare a project site (replace `FrankfurtRacer` with your repository name):

```sh
npm ci
NEXT_PUBLIC_BASE_PATH=/FrankfurtRacer npm run build:pages
```

Upload **the contents of `out/`**, including `.nojekyll`. Use an empty
`NEXT_PUBLIC_BASE_PATH` for an `owner.github.io` repository or root custom domain.
The build stages a client-only copy without API/server sources or `.env.local`;
it never moves the working source tree or needs a database. The regular
`npm run build` remains the full server edition.

For GitHub deployment:

1. Push this code to your GitHub repository (no remote is configured locally yet).
2. In **Settings → Pages → Build and deployment**, choose **GitHub Actions**.
3. In **Actions**, select **Deploy static game to GitHub Pages → Run workflow**.
   The workflow derives the correct base path, builds `out/` and deploys it.

The workflow is manual, not triggered by every push. No deployment has been
performed. Never put MongoDB/geocoder credentials in `NEXT_PUBLIC_*` variables:
they are embedded in public JavaScript. GitHub Pages does not apply the server
edition's custom security headers. Browser sound requires a user gesture;
offline play requires one successful installation over HTTPS first.

### Local MongoDB and Tachyon

With Docker and Docker Compose running, start the optional local services:

```sh
docker compose up -d
docker compose logs -f tachyon-index
```

The first start downloads a pinned, checksum-verified Tachyon worldwide city
index (about 610 MB) and its attribution into `.local/tachyon/`.
Tachyon starts after the download; its index supports city search, not full
street/address coverage. MongoDB data is stored in a separate named volume.
The images are fetched from Docker Hub and GHCR. View readiness with
`docker compose ps`; `docker compose down` stops the services without deleting
the database volume or index. Ports may be changed with `MONGO_PORT` and `TACHYON_PORT` when
running Compose.

If the download container does not trust your network's TLS certificate, install
your organization's CA in its trust store, or download on a host that already
trusts it with `sh scripts/tachyon-index.sh .local/tachyon` and retry
`docker compose up -d`. The host needs `curl`, `sha256sum` and `mktemp`; no TLS
verification should be disabled.

Set these server-only values in `.env.local` (copy `.env.example` first if
needed), then restart Next.js:

```text
MONGODB_URI=mongodb://127.0.0.1:27019
MONGODB_DATABASE=frankfurt_racer
TACHYON_URL=http://127.0.0.1:8789
```

If you change a Compose port, change the corresponding URL too. This setup
exposes both services on loopback only, but MongoDB has **no authentication**:
other local processes can access it. It is for local development on a trusted
machine, not public deployment. See the production notes below for authentication,
TLS and network isolation. Search finds cities; importing a city beyond the
bundled snapshots additionally requires an approved Mapsource account and key.

## Play

Choose an explicit driver name (2–20 letters/numbers/spaces/underscore/hyphen),
then press **Enter** (or **Start engine**). W / ↑ accelerates, A D / ← → turn the
front wheels, S / ↓ brakes. Hold S once stopped to select **reverse**; W returns
to drive. **Space or Shift** is the handbrake: it breaks the rear loose for a
drift. The car has weight and tyre grip, so brake before corners; it cannot pivot
while stationary. A gamepad works (triggers, left stick, A handbrake, Start).
Touch controls include a separate **DRIFT** button and support simultaneous
steering and pedals. **R** recovers to a nearby height-compatible road centreline
and adds 3 seconds.

Click the minimap (or press **M**) to open a full-screen map. Click to place the
spawn point (A), click again to place the destination (B), then press **Enter**
(or **Race this route**) to start. Points snap to a road within 150 m and must be
at least 100 m apart. Picked routes are limited to the downloaded city snapshot
(not live-streamed or autobahn areas), become a plain sprint, are shareable via
`from`/`to` URL parameters and have their own leaderboard. The race is paused while
this map is open. Zoom with the wheel, a pinch, the on-map buttons or **+**/**−**;
drag or use the arrow keys to move around; **0** shows the whole city again.

Buildings fade gradually as the camera approaches (12 m to 2 m), with a soft
transition around the camera-to-car sight line so blocking walls remain see-through.
Their facade details and mounted signs fade together and restore as you move away.
Street names appear on fixed signs
near mapped road junctions and on the minimap, which zooms in to frame car and
destination as you approach. Signs are generated from road names, not mapped
sign locations, and may be absent where no clear roadside placement is found.
After a finish, a new start and destination load automatically. Road signs,
traffic lights, crossings, trees, EV chargers, fuel stations, memorials, public
art, parks, tram tracks and street furniture mapped in OSM are shown for the two
bundled cities. Business names and museum banners appear on the nearest wall, and
tall named buildings carry their name. Placement is approximate and names may be
outdated or missing. Tunnels on the drivable network have portals and a roof that
turns see-through while you are inside; Frankfurt's Theatertunnel is not connected
to that network and is not shown. Signs, signals and crossings are not enforced.
None of these details are available for imported cities.

### City life

- **Trams** run every mapped tram line in both directions and stop for 12 seconds
  at each mapped stop. The headway (four minutes) and speed are invented; this is
  not the RMV timetable.
- **Stops** are drawn in 3D: a shelter with the German "H" sign at mapped bus
  stops, and a platform with shelter and name board beside the track at tram
  stops. They are scenery only (no collisions), placed from map points, so they
  can differ from the real platforms.
- **Cars** circle nearby streets in the right-hand lane, and others are parked at
  the kerb in front of buildings. **Birds** fly in small flocks overhead.

Trams and cars are solid: the car is pushed aside, so steer round. They depend only
on the map and the race clock, so every driver meets the same ones. They do not
react to you, signals or each other (cars are only hidden where they would overlap
a tram).

### Surfaces, rules and barriers

- Road segments follow their heading and longitudinal incline without rolling
  sideways; their width stays level on bridge and tunnel approaches.
- Mapped `surface` changes grip and road colour: paving stones, stone setts,
  cobblestones, gravel and earth are slipperier than asphalt.
- Driving more than a few metres against a one-way street, or making a mapped
  banned turn, adds **5 seconds**. It never blocks the car. Restrictions with a
  via *way*, conditional or vehicle-specific ones are not enforced.
- Mapped bollards, blocks and jersey barriers are solid. Removable, rising and
  flexible bollards, gates and those that permit cars are left open.

### Sound

Engine revs, tyre/skid noise, wind, impacts, checkpoints and start/finish cues are
synthesized locally with Web Audio (no downloaded or third-party audio assets).
Sound starts after a keyboard/touch gesture. The **Sound on/off** button remembers
mute on this browser. Opening the map or leaving the tab silences audio.

### Map navigation

The expanded map uses Leaflet and zooms from street detail out to countries and
continents (zoom levels 2–19). Drag, wheel, pinch and keyboard navigation work
outside the driving area; 0 or the fit button returns to it. The dashed outline
marks the loaded driving area. In the server edition, select **Spawn (A)** and
click any village outside it to load that area's streets and buildings: cached
tiles are used first, and missing tiles are requested from OSM. The spawn snaps
to a driving street within 1 km of the click, and a nearby destination is
suggested, including in villages without alternate-route junctions. You can then
choose another destination on the loaded streets. Loading shows progress, can be
cancelled by closing the map, and leaves the previous area intact on error.
The static GitHub Pages edition cannot load new villages. Country-level browsing
does not download country-wide 3D assets.

The overview requests **only visible** OpenStreetMap raster tiles on demand.
No background prefetch, bulk download or offline tile archive is provided.
Browser HTTP caching and an explicit cross-origin referrer follow the
[OSMF tile policy](https://operations.osmfoundation.org/policies/tiles/).
The public service is best-effort, without an SLA; for significant traffic,
configure an approved provider using `NEXT_PUBLIC_BASEMAP_URL` (a Leaflet URL
template) and `NEXT_PUBLIC_BASEMAP_ATTRIBUTION` (the provider's required HTML).
These settings are public build-time values, never secret credentials. The
background needs a network connection; bundled driving streets and route markers
remain usable if it fails. Attribution stays visible inside the open map.

### Looks

Roads, pavements, ground and lawns use small textures generated in the browser
(`src/game/surfaces.ts`; no image files). Each mapped `surface` gets its own
pattern: asphalt, stone setts, rough cobbles, paving stones, concrete slabs,
gravel, earth or grass. The pattern sizes are illustrative, not surveyed.

Bundled cities draw roof shapes from Hesse's official LoD2 building model
(© Hessische Verwaltung für Bodenmanagement und Geoinformation,
[dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0)), matched to the OSM
footprints (75–91% of footprints, depending on the city). Other buildings and
streamed map areas use OSM roof tags: gabled, hipped, pyramidal, dome and sloped
roofs on regular footprints. Windows, doors, shopfronts and materials (plaster,
brick, sandstone, glass, concrete) are generated in a shader from the building's
use, height and ID; they are invented, not surveyed. Mapped building and roof
colours are used (softened). LoD2 changes looks only: collisions stay on the OSM
footprints. Surface car parks, fountains, bike lanes and cycleways appear where
OSM maps them.

Refresh LoD2 after re-importing a city (the file must match the snapshot version):

```sh
python3 scripts/import_lod2.py frankfurt offenbach hanau darmstadt wiesbaden bad-homburg
```

### Route types

**Sprint** is the default start-to-finish route. **Sights** (museums and
landmarks) and **Chargers** (EV charging stations) visit three numbered stops in
order after the start stop; the last stop is the finish and each type has its own
leaderboard. The minimap marks the nearest museums (M), landmarks (★) and
chargers (⚡), plus the remaining stops.

Reach the dancing gold circle by any route, including open ground and gaps between
buildings. Road edges are not barriers.
Building footprints remain solid (as does the marked extract boundary of imported
cities); bridge and underground-road elevations still matter. Guidance is a bearing and
straight-line distance, not a prescribed route; the road distance is a reference,
not the minimum possible driving distance. The timer continues if a tab is hidden;
physical motion does not fast-forward through obstacles after a long pause.

The current rules are **sim-v13** (moving trams and traffic, surfaces, barriers,
traffic penalties, stop routes, the region around the bundled cities and the full
connected street area; bridge piers mapped as buildings no longer block their deck). Older
**arcade-v1**, **drift-v2** and **sim-v3** to **sim-v12** challenge URLs
and active online runs are rejected explicitly; their scores are not mixed with
current leaderboards. Open a new challenge when upgrading.

Every visit draws a random start and destination, and **New route** draws another.
**Share challenge** copies a URL pinning city, snapshot, seed, route type and
simulation rules; opening that link gives the same challenge.
A version mismatch is an explicit error, never a silently changed course.

## Driving out of town

In the bundled cities there is no city edge: keep driving and the autobahn and
main roads of the region continue at real-world distances, with overpasses,
embankments, slip roads, guardrails, forests and water. Other bundled cities
stream in as you approach them, and the minimap switches to a regional view.

- **Exit and advance boards** use OSM junction numbers and `destination` tags.
  Where OSM has none, the game generates arrows to the towns lying in that
  direction, with straight-line distances. They are not official signage.
- **Yellow signs** at main-road junctions are always generated the same way.
- Challenges (start, finish and stops) stay inside the selected city.
- Roads out of town come from `public/data/highways.json`; they are absent if it
  fails to load. They are prepared in a background worker after the city starts;
  if the worker cannot run, the main thread does it and pauses briefly.
- Prepared regional roads are the Hessen extract; elsewhere only live streets
  (below) are available.

## Live OpenStreetMap map

The downloaded cities are a pre-cache. Beyond them the game loads the map
directly from OpenStreetMap, in roughly 800 m tiles around
the car, through `/api/osm/{x}/{y}`.

- The server asks an Overpass API only for tiles it does not have, one request at
  a time with a 2 s pause, retries briefly when throttled, and stops at a daily
  cap. Tiles are cached for 30 days in MongoDB (collection `osmTiles`), or in
  `.local/osm-tiles/` without MongoDB. An expired copy is served if a refresh
  fails.
- The default is the **public** `overpass-api.de` server. It is a shared
  volunteer service with a [usage policy](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html):
  it can be slow or return 429/502, so the first visit to an area may take a
  while or need a retry (every 30 s). For anything beyond personal use, point
  `OVERPASS_URL` at your own or a contracted instance and set `OSM_USER_AGENT`
  to something that identifies you.
- Live tiles carry what imported tiles do: water, parks, parking, tram and cycle
  tracks, barriers, turn restrictions, street furniture, sights and place names.
  Surveyed roofs are not part of OSM, so they are absent. Tunnels are drawn flat,
  and streets restricted to residents or destinations are omitted, as in the
  bundled maps.
- Moving trams outside the Hessen tram file come from OSM route relations through
  `/api/trams/{x}/{y}` (same queue, cache and limits).
- Live tiles need a running server and are not available offline.

## Streamed map areas

A visit without a link starts in a random neighbourhood of greater Frankfurt. The
browser asks `/api/areas/{x}/{y}` for a block of 4×4 zoom-15 tiles (about 3 km)
and cannot tell where the server got them: the MongoDB `tiles` collection, the
importer's files in `.local/tiles/`, or, for places nobody imported, the live
OSM cache and Overpass described above. Import and load the tiles with:

```sh
.venv/bin/python scripts/import_tiles.py .local/pbf/hessen.osm.pbf \
  --source-url https://download.geofabrik.de/europe/germany/hessen/hessen-latest.osm.pbf   # about 13 minutes
npm run tiles:load                                                    # .local/tiles → MongoDB
```

- The current import covers Frankfurt and its surroundings (longitude 8.47–8.80,
  latitude 50.01–50.23). Run `--help` for the input options.
- Imported areas load in a second or two. The first visit anywhere else fetches 16
  tiles one at a time and can take minutes or need a retry.
- Live areas lack only the surveyed roofs. Buildings use the OSM roof tags.
- Surveyed LoD2 roofs exist only for buildings in the bundled towns.
- An area's version hashes its tile contents, so the server verifies an online run
  against the same map. A reload of changed data starts a new leaderboard.
- Offline, the last six areas visited are cached; only the bundled Frankfurt map
  is guaranteed. The service worker also serves the cached game when a proxy
  answers for a stopped server.

To choose a place, open the city menu and use **Pick anywhere on the map**, an
overview of the region where imported areas are shaded, or search for a city.

## Terrain elevation

Ground height is streamed for anywhere in the world from
[Terrain Tiles on AWS Open Data](https://registry.opendata.aws/terrain-tiles/)
(Mapzen/Tilezen "terrarium" PNGs; no key or account). The browser requests only
the few zoom-13 tiles under the current city, after the city is already playable.

- The source is a surface model (about 30 m detail in Europe, and coarser in some
  places), so rooftops and river noise are filtered out and the ground is smoothed.
  Small embankments and cuttings are lost.
- Slopes are **visual only**: they do not change speed, grip or lap times, so
  offline runs and leaderboard times stay comparable.
- Without a connection the map stays flat and the footer says so. The installed
  offline shell keeps tiles it has already downloaded.
- The data needs [source attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md),
  linked in the map footer. Set `NEXT_PUBLIC_TERRAIN_URL` at build time to use a
  mirror; keep `/elevation-tiles-prod/` in its path if it should be cached offline.

## Data, coverage and licensing

See [DATA.md](DATA.md) for provenance, reproduction, ODbL obligations, extraction
rules, building/elevation approximations and source review.

Six city-centre extracts are bundled: **Frankfurt am Main**, **Offenbach am Main**,
**Hanau**, **Darmstadt**, **Wiesbaden** and **Bad Homburg**, plus the regional road
network between them, all from Geofabrik's hosted Hessen PBF. Additional-city importing is implemented
through **Mapsource's authenticated hosted Overpass API** (live streets out of
town use Overpass as described above). It is disabled until explicitly configured; it is **not live-verified**
without the approved provider account/key, MongoDB and Tachyon.

With these services configured, search a city using Tachyon, then import its
bounded ~2km-square centre. The server fetches raw nodes/ways/relations, assembles
multipolygon buildings, checks a connected collision-clear alternate-route graph,
and stores an immutable ODbL snapshot in MongoDB. Challenge URLs pin its version;
subsequent drivers use that snapshot, not fresh provider data. Missing/partial
coverage, provider errors, limits and disconnected areas are explicit errors.
Geocoding itself does not supply graph data.

The curated, versioned source databases are distributed as downloadable
`public/data/*.json` under **ODbL 1.0**, attributed visibly in the game. Map data:
© OpenStreetMap contributors; extract provider: Geofabrik GmbH. The game is not
affiliated with either organization. Application code and dependency licenses
are separate from the ODbL data; no blanket code-license grant is asserted here.

## Offline behavior

The **production** build installs a same-origin service worker on HTTPS or a
trustworthy localhost origin. Wait for **Frankfurt installed for offline play**
before disconnecting. It precaches the Frankfurt snapshot, HTML and referenced
application JS/CSS. API responses and scores are never service-worker cached.
The regional road file is precached too. Other cities are cached when loaded, but
only Frankfurt is guaranteed by installation.
Development mode intentionally does not install a worker.

After installation, Frankfurt can be reloaded and raced without Next.js, MongoDB,
Tachyon or external map access. An initial visit still needs Next.js. Private
browsing, quota eviction, blocked storage or unsupported service workers may
prevent installation; failures are visible. Local scores are retained in
`localStorage` (last 100 runs), not synchronized, and can be lost when browser
storage is cleared. Unavailable online scores never appear submitted.

## Online scores and trust

MongoDB stores a server-timestamped start with a random single-run bearer token
(only its SHA-256 hash is stored). Finish atomically changes that run from started
to finished; replayed tokens fail. Separate challenges never share a board.
Inputs and JSON bodies are bounded, writes check Origin, unfinished runs expire
after two hours, and rate buckets expire after two minutes. Public leaderboards
return at most 20 scores without tokens or IPs.

Finishes must meet straight-line start-to-destination minimum time/distance
bounds (allowing the 10m finish radius), not the longer reference road route, and fit server elapsed
time plus declared recovery penalties. These reject **obviously impossible**
submissions; they do not prove a client drove the course. A modified client can
forge plausible telemetry. **Every online and local result is unverified.**
There is no anti-cheat guarantee, account system, authenticated identity or
competitive ranking assurance. Nicknames are public and are not reserved.

With MongoDB configured, rate buckets are shared in MongoDB: 12 starts, 20 finishes,
25 searches and 60 board/catalog reads per minute per trusted-proxy IP. Without
MongoDB, search/catalog use bounded, in-process buckets; without a trusted proxy,
all visitors share a single bucket. This conservative fallback is suitable for a
single local/managed instance, not a global abuse-control promise. Put production
behind a trusted, rate-limited gateway. MongoDB unavailability fails closed for
online operations.

## Independent hosting

### Next.js

Use a persistent Node.js managed service supporting Next.js Node routes and local
bundled files. Build with `npm ci && npm run build`, run `npm start` with its assigned
`PORT`, and keep `public/data` with the deployment. Bind the container's hostname
as required by your host (the scripts use loopback for safe local preview; use
`next start --hostname 0.0.0.0` only inside your approved hosting boundary).
Use HTTPS, configure trusted proxy handling, and preserve old immutable deployments
if old challenge links must keep working. This release intentionally rejects old
snapshots rather than migrating scores. Invalidate/bump the service-worker cache
name when publishing changed snapshots or a new offline shell.

### MongoDB

Bring an independently provisioned MongoDB 6+ or compatible managed MongoDB
service. Allow only the application host; use TLS and a database-scoped service
account. The app creates `runs` and `limits` indexes, including TTL and unique
token/bucket indexes. Completed scores currently persist indefinitely; establish
retention, deletion, moderation and privacy processes before public launch.
Do not expose MongoDB to browsers or distribute the connection string.

### Tachyon

The reviewed upstream is [marselnenaj/tachyon](https://github.com/marselnenaj/tachyon),
also published as MarioAllegro/tachyon_geocoder. It is a separately running
Rust geocoder with a Photon-compatible API; it is not an npm library in Next.js.
Follow its pinned-release build and licensing instructions. Example commands
from its README, **not run by this project**:

```sh
tachyon build --pbf /data/germany.osm.pbf --cc de --out /data/shards
tachyon serve --data /data/shards --listen 127.0.0.1:8789
```

Size and prepare the country shard on that service's host. Use a private network
or authenticated TLS reverse proxy, firewall `/metrics` and administrative
endpoints, and set `TACHYON_URL`/`TACHYON_TOKEN` only on Next.js. The browser may
send only a bounded `q` to `/api/search`; it cannot choose upstream URLs, limits,
credentials or headers. The proxy uses a 5-second timeout, rejects redirects,
caps decoded responses at 128 KB, validates GeoJSON and returns a small allowlist
of properties. Geocoder search queries reach your Tachyon deployment; avoid
logging them at your gateway without an appropriate privacy policy.

### Additional-city provider (Mapsource)

Reviewed [API documentation](https://mapsource.io/docs/hosted-overpass-api) and
[terms](https://mapsource.io/terms), effective October 1, 2026. Terms §7 explicitly
preserve downstream source-license rights; raw OSM results remain ODbL. This is
an authenticated commercial hosted service, **not** a public Overpass instance.
Its documented API returns original nodes/ways/relations and an OSM base timestamp;
historical attic queries are not promised or used.

Only after you approve an account/plan and its costs, set:

```text
ENABLE_CITY_IMPORTS=1
MAPSOURCE_API_KEY=<server-only approved key>
CITY_IMPORT_DAILY_LIMIT=10
```

MongoDB and Tachyon must also be configured for the complete search/import flow.
No signup, trial activation, purchase or live authenticated request was performed
during implementation. The published pricing reviewed on 2026-12-28 starts at
$19/month; a card-required trial automatically converts after 10,000 quota units
or 30 days. Prices/terms may change; verify them at
[checkout/pricing](https://mapsource.io/pricing). Never enable an unapproved trial.

Imports use a hardcoded provider origin, a fixed tag/query template (not user
Overpass QL), fixed ~2km-square bounds, ±75° latitude limits, 25-second upstream
timeout, 10 MB decoded-response cap and 120,000-element cap. The server allows
2 attempts/minute/client bucket, one concurrent import deployment-wide, and a
default 10 attempted imports/day deployment-wide (configurable 1–50). Failed
attempts count. These app limits complement, not replace, provider hard limits.
No automatic quota retry or metered-overage opt-in occurs.

Published snapshots are immutable and persist in MongoDB without TTL. Their
version hashes both upstream bytes and conversion/location/name parameters.
`/api/snapshots/<version>` distributes the actual derivative database with
provenance, timestamp, source digest and ODbL attribution. Removing it breaks old
challenge links; keep it for as long as those challenges remain available.
If the provider changes tomorrow, pinned challenges do not change.

## Costs and limits

Bundled game data needs only static bandwidth/storage and client GPU time.
The original Hessen source download is about 334 MB; the small curated JSON
extracts are shipped, not fetched per race. Geofabrik's download service is free
open-data hosting, not a contracted city-query API or an uptime guarantee.
Operator-added bundled cities require a reviewed extract/release; runtime city
imports require the separately approved Mapsource integration above.

Next.js hosting/egress, MongoDB storage/operations, and a separately hosted Tachyon
process/shard can incur provider charges. No price or free-tier entitlement is
assumed. This implementation deploys nothing, buys no services and has no billing
integration. Set budgets/limits in your chosen providers independently.

## Verification

```sh
npm test
npm run typecheck
npm run build
BASE_URL=http://your-running-local-game npm run test:browser
```

Browser tests use installed Google Chrome through Playwright (`channel: chrome`).
They exercise desktop driving/recovery, two-tab identical challenge URLs,
mobile-sized controls/city loading/search outage, and production offline reload.
Use `ARTIFACTS_DIR` to choose screenshot storage. Unit tests cover topology,
islands, separated crossings, access/one-way rules, deterministic alternate routes,
building heights/parts/holes/collisions, fixed-step driving/finish, bounded APIs,
provider failures and two-driver lifecycle/replay with a controlled database
double. A double is **not** a live MongoDB integration check.

Live MongoDB/Tachyon/Mapsource and real phone hardware were not supplied. Their deployment,
interoperability, two-independent-browser online score persistence and sustained
mobile GPU performance, and a real additional-city import remain unverified and
require checks against those services/devices. The approved plan is therefore
**not fully verified end-to-end**. See
[VERIFICATION.md](VERIFICATION.md) for the actual verification record.

## Known limitations

Arcade kinematics and footprint collision checks are intentional; no Rapier/rigid-body
engine, traffic, pedestrians, multiplayer opponents, terrain that affects
physics or photorealistic assets. Bridge and ramp heights are estimated (ramps at most 6%),
and river bridges are drawn as flat decks, not their real architecture. Road widths/layers are approximate; underground roads are
open trenches rather than modeled tunnel interiors. Conditional and via-way turn restrictions,
conditional access and lane-level navigation are not simulated (roads with conditional
access are excluded). Real-world driving must never rely on this game.

Roof shapes are simplified and only drawn on regular footprints; others stay flat. Footprint
parts replace containing outlines and can omit unmodeled portions. Mapped data
can be incomplete; unmapped objects and heights are not inferred as facts.
Road rendering and challenge endpoints use the largest physically connected
collision-clear drivable area; free-roam ground extends across the extract.
Open ground is flat; rivers block the car (bundled cities only), but parks and other
real ground restrictions are not simulated.
Underground cars remain inside approximate road trenches. Rendering uses merged 180m building chunks, coarse distance LOD,
frustum/fog culling and adaptive pixel ratio; quality varies with GPU/device.
