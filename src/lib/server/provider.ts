import { createHash } from "node:crypto";
import osmtogeojson from "osmtogeojson";
import { z } from "zod";
import { conditionalAccess } from "../graph";
import { Point, Snapshot, snapshotSchema } from "../model";
import { HttpError } from "./http";

export const importSchema = z.object({
  name: z.string().trim().min(2).max(80),
  lat: z.number().finite().min(-75).max(75),
  lon: z.number().finite().min(-179.9).max(179.9)
}).strict();
export type ImportLocation = z.infer<typeof importSchema>;
const tags = z.record(z.string(), z.string());
const elementSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("node"), id: z.number().int(), lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), tags: tags.optional() }),
  z.object({ type: z.literal("way"), id: z.number().int(), nodes: z.array(z.number().int()).max(15000), tags: tags.optional() }),
  z.object({ type: z.literal("relation"), id: z.number().int(), members: z.array(z.object({
    type: z.enum(["node", "way", "relation"]), ref: z.number().int(), role: z.string()
  })).max(15000), tags: tags.optional() })
]);
const responseSchema = z.object({
  version: z.number().optional(), generator: z.string().optional(), remark: z.string().optional(),
  osm3s: z.object({ timestamp_osm_base: z.string().datetime() }),
  elements: z.array(elementSchema).max(120000)
});
const roadTypes = new Set(["primary", "secondary", "tertiary", "unclassified", "residential", "living_street",
  "primary_link", "secondary_link", "tertiary_link"]);
const keptTags = new Set(["highway", "name", "access", "vehicle", "motor_vehicle", "motorcar", "oneway",
  "junction", "bridge", "tunnel", "layer", "lanes", "width", "building", "building:part", "height",
  "min_height", "building:levels", "building:min_level", "roof:shape", "roof:height", "roof:levels"]);
const filterTags = (source: Record<string, string>) => Object.fromEntries(Object.entries(source)
  .filter(([k]) => keptTags.has(k) || k.includes("conditional")));

export function providerBounds(location: ImportLocation): [number, number, number, number] {
  const longitude = .009 / Math.cos(location.lat * Math.PI / 180);
  return [location.lon - longitude, location.lat - .009, location.lon + longitude, location.lat + .009];
}
export function providerQuery(location: ImportLocation) {
  const [west, south, east, north] = providerBounds(location);
  const bbox = `${south.toFixed(6)},${west.toFixed(6)},${north.toFixed(6)},${east.toFixed(6)}`;
  return `[out:json][timeout:20][maxsize:33554432];(way["highway"~"^(primary|secondary|tertiary|unclassified|residential|living_street|primary_link|secondary_link|tertiary_link)$"](${bbox});way["building"](${bbox});way["building:part"](${bbox});relation["building"](${bbox});relation["building:part"](${bbox}););(._;>;);out body;`;
}
export function convertProvider(raw: string, location: ImportLocation): Snapshot {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new HttpError(502, "Mapsource returned invalid JSON."); }
  const validated = responseSchema.safeParse(parsed);
  if (!validated.success) throw new HttpError(502, "Mapsource returned incomplete or unsupported OSM data.");
  const data = validated.data;
  if (data.remark) throw new HttpError(502, "Mapsource reported a partial/failed extract. No snapshot was published.");
  const bbox = providerBounds(location);
  const inBounds = (lon: number, lat: number) => lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
  const point = (lon: number, lat: number): Point => [
    Math.round((lon - location.lon) * 111320 * Math.cos(location.lat * Math.PI / 180) * 100) / 100,
    Math.round(-(lat - location.lat) * 111320 * 100) / 100
  ];
  const rawNodes = new Map(data.elements.filter(e => e.type === "node").map(e => [e.id, e]));
  const nodes: Snapshot["nodes"] = {}, roads: Snapshot["roads"] = [];
  for (const element of data.elements) {
    if (element.type !== "way" || !roadTypes.has(element.tags?.highway ?? "")) continue;
    const t = element.tags ?? {}, access = t.motorcar ?? t.motor_vehicle ?? t.vehicle ?? t.access ?? "yes";
    if (!["yes", "permissive", "designated"].includes(access) || conditionalAccess(t)) continue;
    let run: string[] = [];
    const flush = () => { if (run.length > 1) roads.push({ id: String(element.id), nodes: run, tags: filterTags(t) }); run = []; };
    for (const id of element.nodes) {
      const n = rawNodes.get(id);
      if (!n) throw new HttpError(502, "Mapsource omitted referenced road nodes; topology is incomplete.");
      if (!inBounds(n.lon, n.lat)) { flush(); continue; }
      nodes[String(id)] = point(n.lon, n.lat); run.push(String(id));
    }
    flush();
  }
  const features = osmtogeojson(data, { flatProperties: false });
  const buildings: Snapshot["buildings"] = [];
  for (const feature of features.features) {
    const t = feature.properties?.tags ?? {};
    if (!(t.building && t.building !== "no") && !(t["building:part"] && t["building:part"] !== "no")) continue;
    if (feature.properties?.tainted) throw new HttpError(502, "Mapsource building geometry is incomplete.");
    const geometry = feature.geometry;
    if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") continue;
    const coordinates = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    const polygons = coordinates.filter(poly => poly.every(ring => ring.every(p => inBounds(p[0], p[1]))))
      .map(poly => ({ outer: poly[0].map(p => point(p[0], p[1])), holes: poly.slice(1).map(ring => ring.map(p => point(p[0], p[1]))) }));
    if (polygons.length) buildings.push({ id: String(feature.id), tags: filterTags(t), polygons });
  }
  if (roads.length < 20) throw new HttpError(422, "No sufficient drivable road coverage here. Try a nearby city centre.");
  const digest = createHash("sha256").update(raw).digest("hex");
  const identity = createHash("sha256").update(JSON.stringify({ location, digest, converter: 1 })).digest("hex");
  const city = `city-${createHash("sha256").update(`${location.lat},${location.lon}`).digest("hex").slice(0, 12)}`;
  return snapshotSchema.parse({
    schema: 1, city, name: location.name, version: `${city}-v1-${identity.slice(0, 12)}`,
    origin: [location.lon, location.lat], bbox,
    provenance: {
      provider: "Mapsource authenticated hosted Overpass", source: "https://api.mapsource.io/interpreter",
      sha256: digest, timestamp: data.osm3s.timestamp_osm_base, license: "ODbL-1.0",
      attribution: "© OpenStreetMap contributors", importer: "Mapsource converter v1"
    }, nodes, roads, buildings
  });
}
export function importsEnabled() {
  return process.env.ENABLE_CITY_IMPORTS === "1" && !!process.env.MAPSOURCE_API_KEY && !!process.env.MONGODB_URI;
}
export async function fetchProvider(location: ImportLocation) {
  if (!importsEnabled()) throw new HttpError(503, "Additional-city imports require approved Mapsource credentials, ENABLE_CITY_IMPORTS=1 and MongoDB. Bundled cities still work.");
  const response = await fetch("https://api.mapsource.io/interpreter", {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(25000),
    headers: { Authorization: `Bearer ${process.env.MAPSOURCE_API_KEY}`, "Content-Type": "text/plain" },
    body: providerQuery(location)
  });
  if (!response.ok) throw new HttpError(502, `Mapsource returned HTTP ${response.status}. No snapshot was published; check coverage, credentials or plan limits.`);
  const reader = response.body?.getReader();
  if (!reader) throw new HttpError(502, "Mapsource returned no data.");
  let size = 0; const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 10000000) { await reader.cancel(); throw new HttpError(502, "City response exceeded the 10 MB import limit. Try a less dense area."); }
    chunks.push(value);
  }
  return convertProvider(Buffer.concat(chunks).toString("utf8"), location);
}
