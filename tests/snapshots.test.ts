import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CITIES, snapshotSchema } from "../src/lib/model";
import { buildGraph, generateChallenge } from "../src/lib/graph";
import { prepareBuildings } from "../src/lib/buildings";
import { createCar, stepCar, type Car } from "../src/lib/driving";
import { streetSigns } from "../src/game/labels";
describe("distributed real OSM snapshots", () => {
  for (const city of CITIES) it(`${city.name} has provenance, mapped buildings and multiple playable challenges`, () => {
    const snapshot = snapshotSchema.parse(JSON.parse(readFileSync(`public/data/${city.id}.json`, "utf8")));
    expect(snapshot.provenance.source).toContain("download.geofabrik.de");
    expect(snapshot.provenance.timestamp).not.toBe("unknown");
    expect(snapshot.buildings.length).toBeGreaterThan(100);
    const buildings = prepareBuildings(snapshot), graph = buildGraph(snapshot, buildings.collides);
    expect(graph.component.size).toBeGreaterThan(100);
    const signs = streetSigns(graph, buildings.collides);
    expect(signs.length).toBeGreaterThan(20);
    expect(signs.every(sign => !buildings.collides(sign.point, sign.y) && !graph.inWater(sign.point))).toBe(true);
    expect(signs.some((sign, i) => signs.slice(i + 1).some(other => other.name === sign.name &&
      Math.hypot(other.point[0] - sign.point[0], other.point[1] - sign.point[1]) < 40))).toBe(false);
    for (const seed of [0, 42, 20261228]) {
      const challenge = generateChallenge(snapshot, graph, seed);
      expect(challenge.alternate).toBeGreaterThanOrEqual(challenge.shortest);
      let car: Car = { ...createCar(graph, challenge), phase: "running" };
      expect(graph.component.has(graph.edges[car.edge].a)).toBe(true);
      expect(graph.component.has(graph.edges[car.edge].b)).toBe(true);
      for (let i = 0; i < 60; i++) car = stepCar(car, { throttle: true, brake: false, left: false, right: false }, graph, challenge, buildings.collides);
      expect(car.travelled).toBeGreaterThan(1);
    }
    expect(buildings.buildings.length).toBeGreaterThan(100);
    expect(buildings.buildings.some(b => b.tags.height || b.tags["building:levels"])).toBe(true);
  });
});
