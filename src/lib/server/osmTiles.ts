import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import osmtogeojson from "osmtogeojson";
import { z } from "zod";
import type { MapTile } from "../areas";
import { Point, Snapshot } from "../model";
import { TILE_ZOOM, tileBounds } from "../tiles";
import type { TramFile } from "../trams";
import { HttpError } from "./http";
import { getDb } from "./mongo";
import { Element, Feature, detailQuery, detailsOf } from "./osmFeatures";
import { convertRoutes, tramQuery } from "./tramRoutes";

export type LiveTile = Omit<MapTile, "release" | "source">;

const DAY = 86400000, VERSION = 2, MAX_BYTES = 24000000, MAX_QUEUE = 24;
const ROADS = "^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$";
const keptTags = new Set(["highway", "name", "ref", "access", "vehicle", "motor_vehicle", "motorcar", "oneway",
  "junction", "bridge", "tunnel", "layer", "lanes", "width", "surface", "building", "building:part", "height",
  "min_height", "building:levels", "building:min_level", "building:colour", "roof:shape", "roof:height",
  "roof:levels", "roof:colour"]);
const filterTags = (source: Record<string, string> = {}) => Object.fromEntries(Object.entries(source)
  .filter(([k, v]) => (keptTags.has(k) || k.includes("conditional")) && k.length <= 100 && v.length <= 500));

const tags = z.record(z.string(), z.string()).optional();
const responseSchema = z.object({
  remark: z.string().optional(),
  osm3s: z.object({ timestamp_osm_base: z.string() }),
  elements: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("node"), id: z.number(), lat: z.number(), lon: z.number(), tags }),
    z.object({ type: z.literal("way"), id: z.number(), nodes: z.array(z.number()), tags }),
    z.object({ type: z.literal("relation"), id: z.number(), tags, members: z.array(z.object({
      type: z.enum(["node", "way", "relation"]), ref: z.number(), role: z.string()
    })) })
  ])).max(300000)
});

const overpassBox = (west: number, south: number, east: number, north: number) =>
  [south, west, north, east].map(n => n.toFixed(6)).join(",");

export function tileQuery(x: number, y: number) {
  const bbox = overpassBox(...tileBounds(x, y));
  return `[out:json][timeout:25][maxsize:67108864];(way["highway"~"${ROADS}"](${bbox});way["building"](${bbox});way["building:part"](${bbox});relation["building"](${bbox});relation["building:part"](${bbox});${detailQuery(bbox)});(._;>;);out body;`;
}

function parse(raw: unknown) {
  const parsed = responseSchema.safeParse(raw);
  // A remark means the server ran out of time or memory and the answer is partial.
  if (!parsed.success || parsed.data.remark) throw new HttpError(502, "OpenStreetMap returned incomplete data.");
  return parsed.data;
}

/** Keeps each road segment and building in exactly one tile, so neighbours never draw it twice. */
export function convertTile(raw: unknown, x: number, y: number): LiveTile {
  const data = parse(raw);
  const [west, south, east, north] = tileBounds(x, y);
  const owns = ([lon, lat]: Point) => lon >= west && lon < east && lat >= south && lat < north;
  const round = (n: number) => Math.round(n * 1e7) / 1e7;
  const all = new Map<number, Point>();
  for (const e of data.elements) if (e.type === "node") all.set(e.id, [round(e.lon), round(e.lat)]);
  const nodes: MapTile["nodes"] = {}, roads: Snapshot["roads"] = [];
  for (const element of data.elements) {
    if (element.type !== "way" || !new RegExp(ROADS).test(element.tags?.highway ?? "")) continue;
    let run: string[] = [];
    const flush = () => { if (run.length > 1) roads.push({ id: String(element.id), nodes: run, tags: filterTags(element.tags) }); run = []; };
    for (let i = 1; i < element.nodes.length; i++) {
      const [a, b] = [element.nodes[i - 1], element.nodes[i]], p = all.get(a), q = all.get(b);
      if (!p || !q || !owns([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])) { flush(); continue; }
      nodes[a] = p; nodes[b] = q;
      if (!run.length) run.push(String(a));
      run.push(String(b));
    }
    flush();
  }
  const buildings: Snapshot["buildings"] = [];
  const { features } = osmtogeojson(data, { flatProperties: false });
  for (const feature of features) {
    const t: Record<string, string> = feature.properties?.tags ?? {};
    if (!(t.building && t.building !== "no") && !(t["building:part"] && t["building:part"] !== "no")) continue;
    const geometry = feature.geometry;
    if (feature.properties?.tainted || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) continue;
    const coordinates = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    const ring = (points: number[][]) => points.map(p => [round(p[0]), round(p[1])] as Point);
    const polygons = coordinates.filter(poly => poly[0].length >= 4)
      .map(poly => ({ outer: ring(poly[0]), holes: poly.slice(1).map(ring) }));
    if (polygons.length && owns(polygons[0].outer[0])) buildings.push({ id: String(feature.id), tags: filterTags(t), polygons });
  }
  return { x, y, timestamp: data.osm3s.timestamp_osm_base, nodes, roads, buildings,
    ...detailsOf(data.elements as Element[], features as Feature[], [west, south, east, north]) };
}

export type Cached = { fetchedAt: number; tile: unknown };
export type TileStore = { get(key: string): Promise<Cached | null>; set(key: string, value: Cached): Promise<void> };

export function diskStore(directory: string): TileStore {
  const file = (key: string) => path.join(directory, `${key}.json`);
  return {
    async get(key) {
      try { return JSON.parse(await readFile(file(key), "utf8")) as Cached; } catch { return null; }
    },
    async set(key, value) {
      await mkdir(directory, { recursive: true });
      const temporary = `${file(key)}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(value)); await rename(temporary, file(key));
    }
  };
}

// MongoDB when configured, shared by all instances; local disk otherwise or while it is down.
function defaultStore(): TileStore {
  const disk = diskStore(process.env.OSM_CACHE_DIR || path.join(process.cwd(), ".local", "osm-tiles"));
  if (!process.env.MONGODB_URI) return disk;
  const collection = async () => (await getDb()).collection<Cached & { _id: string }>("osmTiles");
  return {
    async get(key) {
      try {
        const found = await (await collection()).findOne({ _id: key });
        if (found) return { fetchedAt: found.fetchedAt, tile: found.tile };
      } catch { /* fall back to disk */ }
      return disk.get(key);
    },
    async set(key, value) {
      try { await (await collection()).replaceOne({ _id: key }, value, { upsert: true }); }
      catch { await disk.set(key, value); }
    }
  };
}

async function download(query: string): Promise<unknown> {
  const request = () => fetch(process.env.OVERPASS_URL || "https://overpass-api.de/api/interpreter", {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(40000),
    headers: {
      "User-Agent": process.env.OSM_USER_AGENT || "FrankfurtRacer/0.1 (cached map tiles)",
      "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json"
    },
    body: new URLSearchParams({ data: query })
  });
  let response = await request();
  // The public server refuses bursts for a few seconds; wait politely before giving up.
  for (const wait of [5000, 10000]) {
    if (response.status !== 429 && response.status !== 504) break;
    await response.body?.cancel();
    await new Promise(resolve => setTimeout(resolve, wait));
    response = await request();
  }
  if (!response.ok) throw new HttpError(502, `OpenStreetMap server returned HTTP ${response.status}.`);
  const reader = response.body?.getReader();
  if (!reader) throw new HttpError(502, "OpenStreetMap server returned no data.");
  let size = 0; const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); throw new HttpError(502, "Map tile is too large."); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new HttpError(502, "OpenStreetMap server returned invalid data."); }
}

/**
 * Serves tiles and tram routes from the cache and asks OpenStreetMap only for missing or expired ones,
 * one request at a time, with a pause after errors and a daily cap.
 */
export function createTileService({ store = defaultStore(), fetcher = download, now = Date.now,
  gapMs = 2000 }: { store?: TileStore; fetcher?: typeof download; now?: () => number; gapMs?: number } = {}) {
  const pending = new Map<string, Promise<unknown>>();
  let queue: Promise<unknown> = Promise.resolve(), queued = 0, pausedUntil = 0, day = 0, used = 0;

  async function upstream<T>(query: string, convert: (raw: unknown) => T) {
    if (now() < pausedUntil) throw new HttpError(503, "The OpenStreetMap server asked us to wait. Try again shortly.");
    const today = Math.floor(now() / DAY);
    if (today !== day) { day = today; used = 0; }
    if (used >= (Number(process.env.OSM_DAILY_LIMIT) || 2000)) throw new HttpError(429, "Today's map download limit is reached.");
    used++;
    try { return convert(await fetcher(query)); }
    catch (error) { pausedUntil = now() + 30000; throw error; }
    finally { if (gapMs) await new Promise(resolve => setTimeout(resolve, gapMs)); }
  }

  async function load<T>(key: string, query: string, convert: (raw: unknown) => T): Promise<T> {
    const cached = await store.get(key) as { fetchedAt: number; tile: T } | null;
    const ttl = (Number(process.env.OSM_TILE_TTL_DAYS) || 30) * DAY;
    if (cached && now() - cached.fetchedAt < ttl) return cached.tile;
    if (queued >= MAX_QUEUE) {
      if (cached) return cached.tile;
      throw new HttpError(429, "Too many map downloads are waiting.");
    }
    queued++;
    const turn = queue.then(() => upstream(query, convert)).finally(() => { queued--; });
    queue = turn.catch(() => {});
    try {
      const tile = await turn;
      await store.set(key, { fetchedAt: now(), tile }).catch(() => console.error("[racer-api] Map tile could not be cached"));
      return tile;
    } catch (error) {
      // An old copy beats a hole in the map.
      if (cached) return cached.tile;
      throw error;
    }
  }

  function once<T>(key: string, query: string, convert: (raw: unknown) => T) {
    let request = pending.get(key) as Promise<T> | undefined;
    if (!request) {
      request = load(key, query, convert).finally(() => pending.delete(key));
      pending.set(key, request);
    }
    return request;
  }

  return Object.assign((x: number, y: number) =>
    once(`v${VERSION}-${TILE_ZOOM}-${x}-${y}`, tileQuery(x, y), raw => convertTile(raw, x, y)), {
    /** Tram routes running through [west, south, east, north]. */
    trams: (bbox: [number, number, number, number]): Promise<TramFile> => {
      const box = overpassBox(...bbox);
      return once(`trams-v1-${box}`, tramQuery(box), raw => convertRoutes(parse(raw).elements as Element[]));
    }
  });
}

let service: ReturnType<typeof createTileService> | undefined;
export const getTile = (x: number, y: number) => (service ??= createTileService())(x, y);
export const getTrams = (bbox: [number, number, number, number]) => (service ??= createTileService()).trams(bbox);
