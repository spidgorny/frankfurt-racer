import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Area, MapTile, areaTiles, assembleArea } from "../areas";
import { getDb } from "./mongo";
import { getTile } from "./osmTiles";

export type TileSource = (x: number, y: number) => Promise<MapTile | null>;

const fromMongo: TileSource = async (x, y) => {
  if (!process.env.MONGODB_URI) return null;
  try {
    const collection = (await getDb()).collection<MapTile & { _id: string }>("tiles");
    const found = await collection.findOne({ _id: `${x}/${y}` });
    if (!found) return null;
    const { _id, ...tile } = found;
    return tile;
  } catch { return null; }
};

// The importer's files, so imported areas still work while MongoDB is down.
const fromDisk: TileSource = async (x, y) => {
  try {
    const file = path.join(process.env.MAP_TILE_DIR || path.join(process.cwd(), ".local", "tiles"), String(x), `${y}.json`);
    return JSON.parse(await readFile(file, "utf8")) as MapTile;
  } catch { return null; }
};

// Places nobody imported come from OpenStreetMap, with everything but the surveyed roofs.
const fromLive: TileSource = async (x, y) => {
  const tile = await getTile(x, y);
  return { ...tile, release: createHash("sha256").update(JSON.stringify(tile)).digest("hex").slice(0, 16) };
};

const SOURCES = [fromMongo, fromDisk, fromLive];

export async function getMapTile(x: number, y: number, sources: TileSource[] = SOURCES): Promise<MapTile> {
  for (const source of sources) {
    const tile = await source(x, y);
    if (tile) return tile;
  }
  throw new Error(`No map tile ${x}/${y}`);
}

const HOLD = 600000, KEPT = 6;
const areas = new Map<string, { until: number; area: Promise<Area> }>();

// The live map service pauses for 30 s after an error.
const RETRY_AFTER = 31000, RETRIES = 2;

async function load(x: number, y: number, sources?: TileSource[]) {
  const tiles: MapTile[] = [];
  let retries = sources ? 0 : RETRIES;
  // In order: live downloads queue up anyway, and a failure keeps the tiles already cached.
  for (const [tx, ty] of areaTiles(x, y)) {
    for (;;) {
      try { tiles.push(await getMapTile(tx, ty, sources)); break; }
      catch (error) {
        if (retries-- <= 0) throw error;
        await new Promise(resolve => setTimeout(resolve, RETRY_AFTER));
      }
    }
  }
  const hash = createHash("sha256").update(tiles.map(t => `${t.x}/${t.y}:${t.release}`).sort().join()).digest("hex").slice(0, 12);
  return assembleArea(x, y, hash, tiles);
}

export function loadArea(x: number, y: number, sources?: TileSource[]) {
  if (sources) return load(x, y, sources);
  const key = `${x}/${y}`;
  let entry = areas.get(key);
  if (!entry || entry.until < Date.now()) {
    entry = { until: Date.now() + HOLD, area: load(x, y).catch(e => { areas.delete(key); throw e; }) };
    areas.delete(key); areas.set(key, entry);
    for (const old of areas.keys()) { if (areas.size <= KEPT) break; areas.delete(old); }
  }
  return entry.area;
}
