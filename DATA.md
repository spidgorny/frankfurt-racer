# OSM source and snapshot contract

## Reviewed sources (2026-12-28)

- [Geofabrik free OSM downloads](https://download.geofabrik.de/) explicitly offers
  downloadable OSM extracts. [Technical documentation](https://download.geofabrik.de/technical.html)
  identifies PBF as raw OSM with complete ways/relations, unlike incomplete
  thematic shapefiles. Public files omit contributor personal metadata.
- [Hessen download](https://download.geofabrik.de/europe/germany/hessen/) provides
  the source used here:
  `https://download.geofabrik.de/europe/germany/hessen/hessen-latest.osm.pbf`.
- [OpenStreetMap copyright](https://www.openstreetmap.org/copyright) permits copying,
  adapting and distributing with attribution and ODbL share-alike.
- [OSMF produced-work guideline](https://osmfoundation.org/wiki/Licence/Community_Guidelines/Produced_Work_-_Guideline)
  distinguishes renderings from derivative databases. These JSON extracts are
  treated as **derivative databases**, not merely produced-work screenshots.
- Data license: [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
  Preserve attribution, provenance and this license notice when redistributing.
  Publish adapted data under ODbL, and make the underlying derivative database
  available when publishing produced works as required by the license.
  This repository distributes those databases directly via `/data/*.json`.
  This is implementation guidance, not legal advice.

No OSM Foundation raster tiles are prefetched, no visual tiles are treated as a
road graph, and Nominatim is not used. Geofabrik is the hosted OSM source for
bundled cities. Upstream availability does not affect a bundled Frankfurt race.

### Live tiles

Outside the bundled cities the server fetches zoom-15 squares of the same features
the importer keeps (see below) from an Overpass API (by default the public `overpass-api.de`, subject
to its [usage policy](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html);
override with `OVERPASS_URL`). Requests are serialised, capped per day and cached
for 30 days. Each road segment and building belongs to exactly one tile. Cached
tiles are derivative databases under ODbL, attributed in the map footer and
publicly readable from `/api/osm/{x}/{y}` with their OSM data timestamp.
Live tiles are not pinned snapshots. While driving out of a bundled city they never
change its challenge.

### Streamed areas

`scripts/import_tiles.py` slices a checksummed Geofabrik PBF into the same zoom-15
tiles, adding water, parks, parking, trams, cycleways, barriers, turn restrictions,
street furniture, sights and roof data; `npm run tiles:load` stores them in
MongoDB (`tiles`). `/api/areas/{x}/{y}` joins 16 tiles into a snapshot whose
version includes a hash of every tile's content, and challenges in that area are
generated from it. A tile missing from the import falls back to the live source,
so such an area is only as stable as that cache. The same ODbL obligations apply;
the data is publicly readable through the area endpoint.

### Optional runtime imports

[Mapsource hosted Overpass](https://mapsource.io/docs/hosted-overpass-api) returns
raw OSM topology, geometry, access/layer tags and multipolygon members; its
[terms §7](https://mapsource.io/terms) preserve downstream ODbL rights.
This authenticated commercial provider was reviewed, but **not live-verified**
without an approved account/key. No public Overpass endpoint is substituted.
See README for explicit cost approval/configuration.

The bounded fixed query retrieves roads, buildings/parts, relation members and
referenced nodes. `osmtogeojson` assembles building multipolygons/holes; roads
use original node references, not polygon conversion. Missing referenced nodes,
tainted geometry, provider partial-result remarks and insufficient graph coverage
reject an import. Immutable MongoDB snapshots include the provider timestamp
and raw response SHA-256. Version IDs additionally include location, user-visible
name and converter revision; identical upstream bytes projected at different
origins cannot silently share a version. The curated derivative data is publicly
downloadable from `/api/snapshots/<version>` under ODbL.

## Pinned source

```text
SHA-256: 2df7930b1a522c7686490b4b84e52ae4817f91ade57cf4d2fd67d51cce2e88a6
OSM replication timestamp: 2026-12-27T21:21:36Z
Frankfurt snapshot: frankfurt-v2-2df7930b1a52
Offenbach snapshot: offenbach-v2-2df7930b1a52
Hanau snapshot: hanau-v2-2df7930b1a52
Darmstadt snapshot: darmstadt-v2-2df7930b1a52
Wiesbaden snapshot: wiesbaden-v2-2df7930b1a52
Bad Homburg snapshot: bad-homburg-v2-2df7930b1a52
Importer: scripts/import_osm.py v2
Physics/boundaries/challenge generation: sim-v12
Schema: 1
```

Distributed JSON SHA-256 values:

```text
frankfurt.json 92d1eae68e57a805676fb90937e6bc73f81fd9496abf4c6b614c2a9ff4cf64a1
offenbach.json 72ccf44b9c9f23f4b0c2f7a42d923339e40e7952b569808bedbf2ea84502ae5d
hanau.json 5a007d44f66540e3e021f9bf4df00f4ab284905696986d78f39e1a9013325343
darmstadt.json b8f9586f1d0710541c535fa08d3a8cce1136908ef0cb38161b6bcb0d6043b71c
wiesbaden.json baca32471342371cd2abe0b8fc1687f2bf7ad44bef6cc8757a09ba63fa299660
bad-homburg.json fca21ef2803f6aaf9f9c34b931a6c2034305011b30f64b09b1501b791dd8830c
```

The `latest` source URL is mutable: a later download must **not** be substituted
for this hash. Geofabrik's directory may retain dated files temporarily but does
not promise permanent source archives. Archive the exact source PBF in your own
approved storage for long-term raw-source reproduction. The curated JSON
databases themselves are included and are sufficient to replay this release.
No contributor names, IDs or changesets are added.

## Reproduce / add coverage

Use Python 3.11+ with a compiler-compatible wheel of the pinned pyosmium version:

```sh
python3 -m venv .venv
.venv/bin/pip install -r scripts/requirements.txt
# Obtain/archive the exact source file above as hessen.osm.pbf, then:
.venv/bin/python scripts/import_osm.py hessen.osm.pbf \
  --source-url https://download.geofabrik.de/europe/germany/hessen/hessen-latest.osm.pbf \
  --expected-sha256 2df7930b1a522c7686490b4b84e52ae4817f91ade57cf4d2fd67d51cce2e88a6
npm test
```

The importer also writes `<city>-props.json` under the same ODbL terms:

- `objects`: signs, signals, crossings, trees, lamps, EV chargers, fuel stations,
  memorials, public art and similar street furniture;
- `places`: names of shops, restaurants, offices, hotels and museums;
- `green`: park, grass, garden and forest outlines;
- `tram`: surface tram track lines;
- `parking`: surface car park outlines;
- `cycle`: separate cycleway lines.

Add `--props-only` to the command above to regenerate only those files without
touching road/building snapshots. They are visual scenery, not part of physics or
challenge rules. Coverage depends entirely on what OSM mappers recorded.

Moving trams use `public/data/trams.json` (ODbL): for each `route=tram` relation
line, up to two directions with their track geometry and stop positions. Refresh it
with the command below. It moves obstacles, so bump the rules version if it changes.

Where the file has no tram route, the server fetches the area's `route=tram`
relations from Overpass and converts them the same way (`tramRoutes.ts`).

```sh
.venv/bin/python scripts/import_trams.py hessen.osm.pbf
```

The city snapshot itself holds what affects play, so every driver on a version
shares it: `barriers` (bollard, block and jersey-barrier positions), `restrictions`
(`[fromWay, viaNode, toWay, "no"|"only"]`, node-via restrictions only) and `pois`
(museums, landmarks and charging stations used for stop routes). Road `surface`,
`cycleway*` and building `building:colour`/`roof:colour` tags are retained.

Each city snapshot also holds `water`: river and lake polygons
(`natural=water` / `waterway=riverbank`), clipped to the bbox. `--water-only`
rewrites just that key from the same PBF. Cities imported through Mapsource have
no water data, so their bridges are treated as ordinary raised roads.

Importing a full regional PBF in Python can take many minutes and substantial
memory; it is an **offline operator task**, never a browser request or Next.js
function. Output order, projected coordinates, building defaults and challenge
selection are deterministic for the same source and importer/rules.

To support more cities, review a permissible raw-data extract source and its
terms, add an explicit bbox/origin in `CITIES` in the importer, add its catalogue
entry in `src/lib/model.ts`, regenerate, validate connectivity/collision-clear
alternate routes, run tests and visually inspect the city. Release the new
snapshot and attribution together. Do not fetch arbitrary user-supplied URLs.
Tachyon coordinates are for matching a search result to a reviewed city catalogue,
not permission to download or synthesize new graph data.

Bounding boxes `[west,south,east,north]`:

| City | Bounding box | Local origin lon/lat |
|---|---|---|
| Frankfurt | `[8.661,50.099,8.701,50.123]` | `[8.681,50.111]` |
| Offenbach | `[8.75,50.095,8.78,50.111]` | `[8.765,50.103]` |

Hanau, Darmstadt, Wiesbaden and Bad Homburg bounding boxes are in `CITIES` in
the importer.

### Regional roads

`highways.json` (same source PBF and ODbL terms) is what lets a drive continue
beyond a city: motorway to primary roads across the region, secondary roads near
the cities, motorway junction numbers and names, city and town places, water and
forest outlines. It is written by every import; `--highways-only` writes nothing
else. Unnamed roads are labelled with their `ref`. Motorways and trunk roads are
drivable only in this regional network.

Coordinates use a local equirectangular projection in metres: x east, z south.
It is a local arcade approximation, not survey-grade geography.

## Roads and boundaries

Only primary/secondary/tertiary links, primary/secondary/tertiary,
unclassified/residential/living streets are eligible. No motorway/trunk,
footway, pedestrian plaza, track or parking/service road is assumed drivable.
The most specific `motorcar`, `motor_vehicle`, `vehicle`, `access` tag wins.
Only yes/permissive/designated access is allowed. The bundled city import excludes
any way with a conditional tag, which is intentionally conservative. Live tiles and
other cities exclude only conditional *access*; speed or parking conditions do not
close a road.

The raw curated database retains original OSM node IDs, road geometry, access,
one-way, junction, bridge/tunnel/layer, lanes/width and names. Boundary clipping
keeps runs of original nodes inside the bbox; it does not invent joined endpoints.
Multipolygon building relations and inner rings are assembled by libosmium.
Turn restriction relations with a single via node are imported; via-way,
conditional and vehicle-specific ones are not.

Junctions connect by shared OSM node IDs, never by visual x/z intersection.
Separate IDs at a bridge crossing stay disconnected. Elevations are derived, not
measured: a bridge deck connected to water stays at street level and the river
surface is drawn 5.5 m below it. Other bridges and underpasses target 5 m per
layer (clamped to [-3,3], default +1/-1), reached by ramps of at most 6% spread
along connected roads, so short structures end up lower. `tunnel=building_passage`
stays flat. This is **not** measured terrain or clearance.

Segments whose sampled centreline collides with simplified building footprints
are removed before graph connectivity/challenge generation. A `building:part`
without any height or level tag is ignored (its outline still stands). The largest
physically connected area supplies rendered roads and challenge endpoints,
identically for every driver on the same snapshot/rules; one-way rules do not
shrink it, but generated routes still have a legal way from start to finish. In **sim-v7**, road
widths do not constrain ground-level movement: open
spaces between buildings and shortcuts are allowed. One-way streets and banned
turns add a 5-second penalty instead of blocking. A barrier mapped on a road node
is widened into posts across that road; posts collide like buildings. Mapped
road surfaces scale tyre grip (0.6–0.97 of asphalt). Buildings remain solid;
glancing collisions slide along their footprints, while direct impacts bounce.
The projected extract bbox is a hard boundary with a visible perimeter.
Overhead roads cannot snap a ground-level car upward; height-compatible roads
support ramps/bridges, and underground cars remain in approximate road trenches.
Water and ramp side walls block ground-level cars.
Ground is flat rather than measured terrain. Excluded and disconnected segments
do not render as roads. The previous road-only rules and scores are not reused.

The seeded generator tries deterministic junction pairs 450m+ apart, with
600–2600m shortest directed routes and an alternate route after omitting a middle
edge, bounded to 2.7x/4500m. If none is found it returns an explicit error. There
is no guaranteed route-generation success for an arbitrary unreviewed dataset.
The displayed directed-road distance is now a reference. Finish validation uses
the straight-line endpoint separation with the 10m finish-radius allowance,
so legal off-road shortcuts are not rejected for being shorter than the road route.

Stop routes (sightseeing, chargers) pick four seeded stops beside drivable
streets, 200–900m apart, and finish at the last after visiting the middle two.

## Buildings and rendering

Real footprints, multipolygon holes, `building:part`, height/min_height,
building levels/min levels, roof shape/height/levels and names are retained.
Containing outline volumes are suppressed when mapped parts exist to avoid
double roofs or filled mapped courtyards. Unmapped portions may therefore be
absent. Collisions use polygon footprints with a 1.1m car radius, holes and vertical
min/max ranges, indexed in 64m cells. They are intentionally simpler than rigid
triangle-mesh collisions.

Deterministic height rules, in priority order:

1. Numeric `height`, supporting metres, feet or `'`.
2. `building:levels * 3m`, plus mapped `roof:height` or `roof:levels * 3m`.
3. Default **12m** if neither is valid.

Height is clamped to 3–300m. Base height uses mapped `min_height`, else
`building:min_level * 3m`, clamped below the roof. Gabled, hipped, pyramidal,
dome and skillion-style roofs are approximated on simple near-rectangular
footprints without holes, inside the total height (a skillion slope direction is
not read from OSM); everything else is flat. Mapped `building:colour` and
`roof:colour` are used where parseable, otherwise colours derive
deterministically from the OSM object ID. No missing heights, facades or landmark
details are claimed accurate.

### LoD2 roofs (visual only)

`scripts/import_lod2.py` reads the Hessian INSPIRE WFS "HE Gebäude - 3D LoD2"
([dataset](https://opendata.hessen.de/de/dataset/3d-gebaudemodell-he-lod2),
licence [dl-de/by-2-0](https://www.govdata.de/dl-de/by-2-0), © Hessische
Verwaltung für Bodenmanagement und Geoinformation), matches its objects to OSM
footprints and writes `public/data/<city>-lod2.json`: roof polygons per OSM ID
in the snapshot's local frame, in decimetres above building ground. The data is
modified (projected, simplified, rounded) and that must stay stated. Walls are
derived from the roof edges, so they can differ from the OSM footprint used for
collisions. The file carries the snapshot version and is ignored on mismatch.
Raw downloads are cached in `.local/lod2/` and not redistributed.

Footprints are extruded with holes, merged in 180m chunks, rendered in detail
nearby and replaced with coarse bounding volumes after 350m, then culled at 950m.
Three.js performs frustum culling; fog obscures far transitions. Adaptive quality
reduces pixel density on slow frames, and a manual low setting is available.
