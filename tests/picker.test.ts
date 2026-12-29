import { describe, expect, it } from "vitest";
import { buildGraph, customChallenge, nearestNode, shortestPath } from "../src/lib/graph";
import { createCar } from "../src/lib/driving";
import { loadCity, resolveChallenge } from "../src/lib/server/challenges";
import { grid } from "./fixtures";

describe("routes picked on the map", () => {
  it("snaps to the nearest road node within reach", () => {
    const graph = buildGraph(grid());
    expect(nearestNode(graph, [210, 30], 150)).toBe("1-0");
    expect(nearestNode(graph, [2000, 2000], 150)).toBeNull();
  });
  it("builds a deterministic challenge and rejects points too close or off the network", () => {
    const data = grid();
    data.nodes.islandA = [2000, 2000]; data.nodes.islandB = [2100, 2000];
    data.roads.push({ id: "island", nodes: ["islandA", "islandB"], tags: { highway: "residential" } });
    data.nodes.near = [40, 0];
    data.roads.push({ id: "stub", nodes: ["0-0", "near"], tags: { highway: "residential" } });
    const graph = buildGraph(data), challenge = customChallenge(data, graph, "0-0", "4-4");
    expect(challenge).toEqual(customChallenge(data, graph, "0-0", "4-4"));
    expect(challenge).toMatchObject({ custom: true, start: "0-0", end: "4-4" });
    expect(() => customChallenge(data, graph, "0-0", "near")).toThrow("100 m");
    expect(() => customChallenge(data, graph, "0-0", "islandA")).toThrow();
  });
  it("faces the car along the first street towards the picked destination", () => {
    const data = grid(), graph = buildGraph(data);
    const heading = createCar(graph, customChallenge(data, graph, "4-0", "0-0")).heading;
    expect(Math.sin(heading)).toBeCloseTo(-1);
  });
  it("lets the server rebuild a picked route from its ID", async () => {
    const { snapshot, graph } = await loadCity("frankfurt");
    const nodes = [...graph.component], start = nodes[0];
    const end = nodes.find(n => shortestPath(graph, start, n).distance > 500)!;
    const challenge = customChallenge(snapshot, graph, start, end);
    expect(await resolveChallenge(challenge.id)).toEqual(challenge);
    await expect(resolveChallenge(challenge.id.replace(/\.0\.sim/, ".5.sim"))).rejects.toMatchObject({ status: 400 });
    await expect(resolveChallenge(challenge.id.replace(/at-.*$/, "at-1-2"))).rejects.toMatchObject({ status: 400 });
  }, 60000);
});
