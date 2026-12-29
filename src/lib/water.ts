import { Point } from "./model";

export type WaterPolygon = { outer: Point[]; holes: Point[][] };
const BAND = 25;

// Even-odd test against shoreline segments bucketed by z, cheap enough for every physics step.
export function waterTest(polygons: WaterPolygon[]) {
  const bodies = polygons.map(({ outer, holes }) => {
    const bands = new Map<number, [Point, Point][]>();
    for (const ring of [outer, ...holes]) for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      for (let band = Math.floor(Math.min(a[1], b[1]) / BAND); band <= Math.floor(Math.max(a[1], b[1]) / BAND); band++) {
        const list = bands.get(band);
        if (list) list.push([a, b]); else bands.set(band, [[a, b]]);
      }
    }
    return bands;
  });
  return (p: Point) => bodies.some(bands => {
    let inside = false;
    for (const [a, b] of bands.get(Math.floor(p[1] / BAND)) ?? [])
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0])) inside = !inside;
    return inside;
  });
}
