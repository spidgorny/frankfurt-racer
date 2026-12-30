import { Point, Snapshot } from "./model";
import type { Lod2 } from "./lod2";
import { OsmTile, tileAt, tileBounds, validTile } from "./tiles";
import { WaterPolygon } from "./water";

/** One stored square of the map. Coordinates are [longitude, latitude]. */
export type MapTile = OsmTile & {
  /** Changes whenever the content does, so servers and players can tell they use the same map. */
  release: string;
  source?: { provider: string; source: string; sha256: string; timestamp: string; importer: string };
  barriers?: Point[]; restrictions?: NonNullable<Snapshot["restrictions"]>; water?: WaterPolygon[];
  green?: Point[][]; parking?: Point[][]; tram?: Point[][]; cycle?: Point[][];
  objects?: [string, number, number, number?][];
  places?: ["business" | "museum" | "landmark", number, number, string][];
  districts?: [string, number, number][];
  /** LoD2 roofs: corners as longitude, latitude, height in decimetres. */
  lod2?: Record<string, number[][]>;
};
export type AreaDetails = {
  objects: [kind: string, x: number, z: number, value?: number][];
  places: ["business" | "museum" | "landmark", number, number, string][];
  green: Point[][]; tram: Point[][]; parking: Point[][]; cycle: Point[][]; lod2?: Lod2;
};
export type Area = { snapshot: Snapshot; details: AreaDetails };

/** An area is the block of tiles around one tile corner. */
const HALF = 2;
export const areaId = (x: number, y: number) => `at-${x}-${y}`;
/** Centre the loaded tile block on the corner nearest the selected place. */
export function areaAt(lon: number, lat: number): [number, number] {
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 85)
    throw new Error("This place is outside the supported map coverage.");
  const [x, y] = tileAt(lon, lat), [west, south, east, north] = tileBounds(x, y);
  const corner: [number, number] = [x + (lon - west > east - lon ? 1 : 0), y + (north - lat > lat - south ? 1 : 0)];
  if (!parseAreaId(areaId(...corner))) throw new Error("This place is outside the supported map coverage.");
  return corner;
}
export function parseAreaId(id: string): [number, number] | null {
  const match = id.match(/^at-(\d{1,6})-(\d{1,6})$/);
  if (!match) return null;
  const x = Number(match[1]), y = Number(match[2]);
  return validTile(x - HALF, y - HALF) && validTile(x + HALF - 1, y + HALF - 1) ? [x, y] : null;
}
export function areaTiles(x: number, y: number): [number, number][] {
  const tiles: [number, number][] = [];
  for (let dx = -HALF; dx < HALF; dx++) for (let dy = -HALF; dy < HALF; dy++) tiles.push([x + dx, y + dy]);
  return tiles;
}

export function areaBounds(x: number, y: number): [number, number, number, number] {
  const [west, south] = tileBounds(x - HALF, y + HALF - 1), [, , east, north] = tileBounds(x + HALF - 1, y - HALF);
  return [west, south, east, north];
}

const byKey = <T,>(key: (item: T) => string) => (a: T, b: T) => {
  const p = key(a), q = key(b);
  return p < q ? -1 : p > q ? 1 : 0;
};

/** Joins tiles into the same kind of snapshot the bundled cities use. The result doesn't depend on tile order. */
export function assembleArea(x: number, y: number, hash: string, tiles: MapTile[]): Area {
  const sorted = [...tiles].sort((a, b) => a.x - b.x || a.y - b.y);
  const round = (n: number, digits: number) => Math.round(n * digits) / digits;
  const [west, , , north] = tileBounds(x, y);
  const origin: Point = [round(west, 1e6), round(north, 1e6)];
  const east = 111320 * Math.cos(origin[1] * Math.PI / 180);
  const at = (lon: number, lat: number): Point => [round((lon - origin[0]) * east, 100), round((origin[1] - lat) * 111320, 100)];
  const point = (p: Point) => at(p[0], p[1]);
  const ring = (points: Point[]) => points.map(point);
  const polygon = (p: WaterPolygon) => ({ outer: ring(p.outer), holes: p.holes.map(ring) });
  const all = <T,>(pick: (tile: MapTile) => T[] | undefined) => sorted.flatMap(tile => pick(tile) ?? []);
  const lines = (pick: (tile: MapTile) => Point[][] | undefined) => all(pick).map(ring);

  const nodes: Snapshot["nodes"] = {};
  for (const tile of sorted) for (const id of Object.keys(tile.nodes).sort()) nodes[id] = point(tile.nodes[id]);
  const roads = all(t => t.roads).sort(byKey(road => `${road.id}/${road.nodes[0]}`));
  const buildings = all(t => t.buildings).sort(byKey(b => b.id)).map(b => ({ ...b, polygons: b.polygons.map(polygon) }));
  const objects: AreaDetails["objects"] = all(t => t.objects).map(([kind, lon, lat, value]) =>
    value === undefined ? [kind, ...at(lon, lat)] : [kind, ...at(lon, lat), value]);
  const places: AreaDetails["places"] = all(t => t.places).map(([kind, lon, lat, name]) => [kind, ...at(lon, lat), name]);
  const lod2: Lod2 = {};
  for (const tile of sorted) for (const [id, roofs] of Object.entries(tile.lod2 ?? {})) {
    lod2[id] = roofs.map(flat => {
      const next: number[] = [];
      for (let i = 0; i + 2 < flat.length; i += 3) {
        const [px, pz] = at(flat[i], flat[i + 1]);
        next.push(Math.round(px * 10), Math.round(pz * 10), flat[i + 2]);
      }
      return next;
    });
  }

  const district = all(t => t.districts)
    .map(([name, lon, lat]) => ({ name, gap: Math.hypot(...at(lon, lat)) }))
    .sort((a, b) => a.gap - b.gap || byKey<{ name: string }>(d => d.name)(a, b))[0]?.name;
  const imported = sorted.find(t => t.source)?.source;
  const timestamp = sorted.map(t => t.timestamp).sort()[0];
  const snapshot: Snapshot = {
    schema: 1, city: areaId(x, y), name: district ?? "OpenStreetMap area",
    version: `${areaId(x, y)}-v1-${hash}`, origin, bbox: areaBounds(x, y),
    provenance: {
      provider: imported?.provider ?? "OpenStreetMap",
      source: imported?.source ?? "https://www.openstreetmap.org",
      sha256: imported?.sha256 ?? hash.padEnd(64, "0"), timestamp, license: "ODbL-1.0",
      attribution: "© OpenStreetMap contributors", importer: imported?.importer ?? "live tiles v1"
    },
    nodes, roads, buildings,
    water: all(t => t.water).map(polygon),
    barriers: all(t => t.barriers).map(point),
    restrictions: all(t => t.restrictions),
    // The same stops a bundled city offers for tours and charger runs.
    pois: [
      ...places.filter(p => p[0] !== "business").map(([kind, px, pz, name]) =>
        [kind as "museum" | "landmark", px, pz, name] as NonNullable<Snapshot["pois"]>[number]),
      ...objects.filter(o => o[0] === "charging").map(([, px, pz]) =>
        ["charging", px, pz, "EV charger"] as NonNullable<Snapshot["pois"]>[number])
    ]
  };
  return {
    snapshot,
    details: {
      objects, places, green: lines(t => t.green), tram: lines(t => t.tram), parking: lines(t => t.parking),
      cycle: lines(t => t.cycle), lod2: Object.keys(lod2).length ? lod2 : undefined
    }
  };
}
