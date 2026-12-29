import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { snapshotSchema } from "../src/lib/model";
import { buildGraph, generateChallenge, shortestPath } from "../src/lib/graph";
import { prepareBuildings } from "../src/lib/buildings";
it("Frankfurt challenge route centre-lines are not blocked by building footprints", () => {
  const data = snapshotSchema.parse(JSON.parse(readFileSync("public/data/frankfurt.json", "utf8")));
  const buildings = prepareBuildings(data), graph = buildGraph(data, buildings.collides);
  const blocked: number[] = [];
  for (const seed of [0, 42, 20261228]) {
    const challenge = generateChallenge(data, graph, seed);
    for (const id of shortestPath(graph, challenge.start, challenge.end).path) {
      const e = graph.edges[id];
      for (let t = 0; t <= 1; t += 1 / Math.ceil(e.length / 2)) {
        if (buildings.collides([e.p[0] + (e.q[0] - e.p[0]) * t, e.p[1] + (e.q[1] - e.p[1]) * t], e.y + (e.y2 - e.y) * t)) {
          blocked.push(id); break;
        }
      }
    }
  }
  expect([...new Set(blocked)]).toEqual([]);
});
