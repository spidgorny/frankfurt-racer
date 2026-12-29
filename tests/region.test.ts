import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { prepareBuildings } from "../src/lib/buildings";
import { buildGraph } from "../src/lib/graph";
import { snapshotSchema } from "../src/lib/model";
import { Highways, buildWorld, destinationsToward, inRect, packWorld, reframe, roadSigns, unpackWorld } from "../src/lib/region";

const home = snapshotSchema.parse(JSON.parse(readFileSync("public/data/frankfurt.json", "utf8")));
const raw: Highways = JSON.parse(readFileSync("public/data/highways.json", "utf8"));
const buildings = prepareBuildings(home);
const world = buildWorld(home, raw, buildings.collides)!;

describe("the region beyond the city", () => {
  it("extends the city graph without renumbering it", () => {
    const own = buildGraph(home, buildings.collides);
    own.edges.forEach((edge, i) => expect([world.graph.edges[i].a, world.graph.edges[i].b]).toEqual([edge.a, edge.b]));
  });

  it("survives being posted from a worker", () => {
    const copy = unpackWorld(structuredClone(packWorld(world)), home);
    expect(copy.signs).toEqual(roadSigns(world));
    expect([copy.graph.edges.length, copy.graph.component.size]).toEqual([world.graph.edges.length, world.graph.component.size]);
    const river = world.region.water[0].outer;
    for (const p of [...river.slice(0, 50), [0, 0] as [number, number]]) {
      expect(copy.graph.inWater(p)).toBe(world.graph.inWater(p));
      expect(copy.graph.open!(p)).toBe(world.graph.open!(p));
    }
  });

  it("can be driven from Frankfurt into every neighbouring city", () => {
    const reachable = [...world.graph.component].map(id => world.graph.nodes.get(id)!);
    for (const rect of world.rects)
      expect(reachable.filter(p => inRect(p, rect)).length, rect.id).toBeGreaterThan(20);
  });

  it("signs exits and junctions with towns in their direction", () => {
    const signs = roadSigns(world);
    const exits = signs.filter(sign => sign.kind === "exit");
    expect(exits.length).toBeGreaterThan(40);
    expect(exits.every(sign => sign.title.startsWith("Ausfahrt") && sign.lines.length > 0)).toBe(true);
    expect(signs.filter(sign => sign.kind === "local").length).toBeGreaterThan(40);
  });

  it("names the next town and the bigger one beyond it, only in the direction of travel", () => {
    const places: Highways["places"] = [["Village", 3000, 0, 2000], ["Metropolis", 20000, 500, 900000], ["Behind", -3000, 0, 5000]];
    expect(destinationsToward(places, [0, 0], Math.PI / 2).map(d => d.text)).toEqual(["Village", "Metropolis"]);
  });

  it("moves coordinates between snapshot origins", () => {
    const [x, z] = reframe([8.7, 50.1], [8.68, 50.11])([0, 0]);
    expect(x).toBeCloseTo(1428, -1);
    expect(z).toBeCloseTo(1113, -1);
  });
});
