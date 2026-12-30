import { describe, expect, it } from "vitest";
import { roadSurface, surfacePixels } from "../src/game/surfaces";

describe("surface textures", () => {
  it("maps OSM surfaces to a texture, falling back to asphalt", () => {
    expect(["sett", "cobblestone", "unhewn_cobblestone", "concrete:plates", "fine_gravel", "asphalt", "", "metal"].map(roadSurface))
      .toEqual(["sett", "sett", "cobble", "concrete", "gravel", "asphalt", "asphalt", "asphalt"]);
  });
  it("keeps the base colour on average, with visible detail", () => {
    for (const kind of ["asphalt", "sett", "cobble", "paving", "concrete", "gravel", "dirt", "grass", "pavement", "yard"] as const) {
      const reds = surfacePixels(kind, 128).filter((_, i) => i % 4 === 0);
      const mean = reds.reduce((a, b) => a + b, 0) / reds.length;
      expect(Math.abs(mean - 128), kind).toBeLessThan(2);
      expect(Math.max(...reds) - Math.min(...reds), kind).toBeGreaterThan(25);
    }
  });
});
