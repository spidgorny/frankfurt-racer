import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { prepareBuildings } from "../src/lib/buildings";
import { buildGraph, generateChallenge } from "../src/lib/graph";
import { snapshotSchema } from "../src/lib/model";
import { TRAM_LENGTH, placeTrams, tramDistance, tramObstacles } from "../src/lib/trams";

const read = (name: string) => JSON.parse(readFileSync(new URL(`../public/data/${name}.json`, import.meta.url), "utf8"));
const data = snapshotSchema.parse(read("frankfurt"));
const buildings = prepareBuildings(data), graph = buildGraph(data, buildings.collides);

describe("parked trams", () => {
  it("stand on straight track, clear of goals, the same for every player", () => {
    const lines = read("frankfurt-props").tram;
    const challenge = generateChallenge(data, graph, 7);
    const goals = [challenge.start, challenge.end].map(id => graph.nodes.get(id)!);
    const trams = placeTrams(lines, graph, buildings.collides, goals);
    expect(trams.length).toBeGreaterThan(5);
    expect(placeTrams(lines, graph, buildings.collides, goals)).toEqual(trams);
    for (const tram of trams) for (const goal of goals) expect(tramDistance(goal, tram)).toBeGreaterThanOrEqual(30);
    expect(placeTrams([[[0, 0], [TRAM_LENGTH - 5, 0]]], graph, () => false)).toEqual([]);
  });

  it("block the car and push it away from their sides and ends", () => {
    const tram = { x: 0, y: 0, z: 0, heading: Math.PI / 2 };
    const { collides, contactNormal } = tramObstacles([tram]);
    expect(collides([14, 0], 0)).toBe(true);
    expect(collides([0, 3], 0)).toBe(false);
    expect(collides([0, 0], 5)).toBe(false);
    const side = contactNormal([0, 2], 0, [0, 2.5])!, end = contactNormal([16, 0], 0, [16.5, 0])!;
    expect(side[0]).toBeCloseTo(0); expect(side[1]).toBeCloseTo(1);
    expect(end[0]).toBeCloseTo(1); expect(end[1]).toBeCloseTo(0);
  });
});
