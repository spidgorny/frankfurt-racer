import { describe, expect, it } from "vitest";
import { buildGraph, customChallenge, nearestNode, shortestPath } from "../src/lib/graph";
import { createCar } from "../src/lib/driving";
import { loadCity, resolveChallenge } from "../src/lib/server/challenges";
import { MAX_MAP_ZOOM, fullView, moveView } from "../src/game/minimap";
import { grid } from "./fixtures";

describe("zooming the full map", () => {
  const graph = buildGraph(grid()), full = fullView(graph);
  it("keeps the point under the cursor in place", () => {
    const zoomed = moveView(graph, 440, 440, full, 4, 320, 220);
    const scale = (zoom: number) => zoom * 400 / 800;
    expect(zoomed.x + 100 / scale(4)).toBeCloseTo(full.x + 100 / scale(1));
    expect(zoomed.z).toBeCloseTo(full.z);
  });
  it("limits zoom and panning, with an explicit reset to the whole city", () => {
    const zoomed = moveView(graph, 440, 440, full, 1000);
    expect(zoomed.zoom).toBe(MAX_MAP_ZOOM);
    expect(moveView(graph, 440, 440, zoomed, 1, 220, 220, -1e6, 1e6)).toMatchObject({ x: 800, z: 0 });
    expect(moveView(graph, 440, 440, zoomed, 0)).toEqual(full);
    expect(moveView(graph, 440, 440, full, 1, 220, 220, 500, 500)).toMatchObject({ zoom: 1, x: 0, z: 0 });
  });
  it("pans at the initial zoom and does not snap back when zooming out", () => {
    const dragged = moveView(graph, 440, 440, full, 1, undefined, undefined, 60, -35);
    expect(dragged).toMatchObject({ zoom: 1, x: full.x - 120, z: full.z + 70 });
    const zoomed = moveView(graph, 440, 440, dragged, 2);
    expect(moveView(graph, 440, 440, zoomed, .5)).toEqual(dragged);
    expect(moveView(graph, 440, 440, dragged, 0)).toEqual(full);
  });
});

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
