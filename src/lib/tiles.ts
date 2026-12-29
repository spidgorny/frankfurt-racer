import { Point, Snapshot } from "./model";

export const TILE_ZOOM = 15;
/** One cached square of live OSM data. Coordinates are [longitude, latitude]. */
export type OsmTile = {
  x: number; y: number; timestamp: string; nodes: Record<string, Point>; roads: Snapshot["roads"];
  buildings: Snapshot["buildings"];
};

const count = 2 ** TILE_ZOOM;
export function tileAt(lon: number, lat: number): [number, number] {
  const radians = lat * Math.PI / 180;
  return [Math.floor((lon + 180) / 360 * count), Math.floor((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * count)];
}
/** [west, south, east, north] */
export function tileBounds(x: number, y: number): [number, number, number, number] {
  const lon = (n: number) => n / count * 360 - 180;
  const lat = (n: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * n / count))) * 180 / Math.PI;
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
}
export const validTile = (x: number, y: number) => [x, y].every(n => Number.isInteger(n) && n >= 0 && n < count);
