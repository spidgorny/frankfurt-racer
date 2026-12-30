import { describe, expect, it } from "vitest";
import { mapCoordinates } from "../src/lib/mapCoordinates";

describe("world-map and driving coordinates", () => {
  it("round-trips positions outside the loaded city without clamping them to its bounds", () => {
    const { point, latLng } = mapCoordinates([8.681, 50.111]);
    for (const location of [[52.52, 13.405], [48.137, 11.575], [53.55, 9.99], [50.111, 8.681]]) {
      const local = point(location[0], location[1]), roundTrip = latLng(local);
      expect(roundTrip[0]).toBeCloseTo(location[0], 10);
      expect(roundTrip[1]).toBeCloseTo(location[1], 10);
    }
    expect(Math.hypot(...point(52.52, 13.405))).toBeGreaterThan(300000);
    expect(point(51, 9)[0]).toBeGreaterThan(0);
    expect(point(51, 9)[1]).toBeLessThan(0);
  });
});
