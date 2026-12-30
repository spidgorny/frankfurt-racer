import type { Point } from "./model";

/** Snapshot coordinates use local east/south metres; maps use latitude/longitude. */
export function mapCoordinates([lon, lat]: Point) {
  const east = 111320 * Math.cos(lat * Math.PI / 180);
  return {
    latLng: ([x, z]: Point): [number, number] => [lat - z / 111320, lon + x / east],
    point: (latitude: number, longitude: number): Point => [(longitude - lon) * east, (lat - latitude) * 111320]
  };
}
