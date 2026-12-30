import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { CoverageError, Graph, buildGraph, customChallenge, generateChallenge } from "../graph";
import { CITIES, Mode, RULES, Snapshot, snapshotSchema } from "../model";
import { HttpError } from "./http";
import { prepareBuildings } from "../buildings";
import { storedSnapshot } from "./snapshots";
import { loadArea } from "./mapTiles";
import { parseAreaId } from "../areas";
const cache = new Map<string, { modified: number; loaded: ReturnType<typeof load> }>();
const dataFile = (city: string) => path.join(process.cwd(), "public", "data", `${city}.json`);
async function load(city: string) {
  const snapshot = snapshotSchema.parse(JSON.parse(await readFile(dataFile(city), "utf8")));
  const buildings = prepareBuildings(snapshot);
  return { snapshot, graph: buildGraph(snapshot, buildings.collides) };
}
export async function loadCity(city: string) {
  if (!CITIES.some(c => c.id === city)) throw new HttpError(404, "City has no reviewed drivable snapshot yet.");
  // Re-read after a data re-import instead of serving the old snapshot until restart.
  const modified = (await stat(dataFile(city))).mtimeMs;
  let entry = cache.get(city);
  if (entry?.modified !== modified) {
    cache.set(city, entry = { modified, loaded: load(city).catch(e => { cache.delete(city); throw e; }) });
  }
  return entry.loaded;
}
// Building a graph takes a moment, so one is kept per assembled area.
const graphs = new WeakMap<Snapshot, Graph>();
async function loadAreaGraph([x, y]: [number, number]) {
  const { snapshot } = await loadArea(x, y);
  let graph = graphs.get(snapshot);
  if (!graph) graphs.set(snapshot, graph = buildGraph(snapshot, prepareBuildings(snapshot).collides));
  return { snapshot, graph };
}
function challengeFor(snapshot: Snapshot, graph: Graph, match: RegExpMatchArray) {
  const [, , seed, , mode, start, end] = match;
  if (!start) return generateChallenge(snapshot, graph, Number(seed), mode as Mode | undefined);
  try {
    if (!graph.component.has(start)) graph = buildGraph(snapshot, prepareBuildings(snapshot).collides, start);
    // Picked routes always carry seed 0, so one pair of points has one leaderboard.
    if (seed === "0") return customChallenge(snapshot, graph, start, end);
    throw new CoverageError("Invalid challenge ID.");
  } catch (e) {
    if (e instanceof CoverageError) throw new HttpError(400, e.message);
    throw e;
  }
}
export async function resolveChallenge(id: string) {
  const match = id.match(/^([a-z0-9-]+-v\d+-[a-f0-9]{12})\.(\d{1,10})\.([a-z0-9-]+)(?:\.(tour|chargers)|\.at-(\w{1,20})-(\w{1,20}))?$/);
  if (!match || Number(match[2]) > 4294967295) throw new HttpError(400, "Invalid challenge ID.");
  if (match[3] !== RULES) throw new HttpError(409, "This challenge uses older driving rules. Start a new challenge.");
  const city = match[1].replace(/-v\d+-[a-f0-9]{12}$/, "");
  if (/^city-[a-f0-9]{12}$/.test(city)) {
    const snapshot = await storedSnapshot(match[1]), buildings = prepareBuildings(snapshot);
    return challengeFor(snapshot, buildGraph(snapshot, buildings.collides), match);
  }
  const area = parseAreaId(city);
  const { snapshot, graph } = area ? await loadAreaGraph(area) : await loadCity(city);
  if (snapshot.version !== match[1]) throw new HttpError(409, "Snapshot or rules version is no longer available.");
  return challengeFor(snapshot, graph, match);
}
