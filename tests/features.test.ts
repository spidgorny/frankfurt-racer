import { describe, expect, it } from "vitest";
import { buildGraph, generateChallenge, shortestPath } from "../src/lib/graph";
import { barrierPosts, prepareBuildings } from "../src/lib/buildings";
import { createCar, stepCar, targetNode, type Car } from "../src/lib/driving";
import { roofFor, roofGeometry } from "../src/game/roofs";
import { grid } from "./fixtures";
import { PENALTY_SECONDS, type Point, type Snapshot } from "../src/lib/model";

const throttle = { throttle: true, brake: false, left: false, right: false };
const EAST = Math.PI / 2;

function drive(data: Snapshot, from: Partial<Car>, frames: number) {
  const graph = buildGraph(data), challenge = generateChallenge(data, graph, 42);
  let car: Car = { ...createCar(graph, challenge), y: 0, phase: "running", ...from };
  for (let i = 0; i < frames; i++) car = stepCar(car, throttle, graph, challenge, () => false);
  return car;
}

describe("road surfaces, traffic rules and barriers", () => {
  it("gives less speed on cobblestones than on asphalt", () => {
    const rough = grid(); rough.roads.find(r => r.id === "row0")!.tags.surface = "cobblestone";
    const from = { x: 20, z: 0, heading: EAST };
    const slow = drive(rough, from, 360), fast = drive(grid(), from, 360);
    expect(slow.surface).toBe("cobblestone");
    expect(slow.speed).toBeLessThan(fast.speed - .5);
  });
  it("penalises driving the wrong way up a one-way street once", () => {
    const data = grid(); data.roads.find(r => r.id === "row0")!.tags.oneway = "-1";
    const car = drive(data, { x: 20, z: 0, heading: EAST }, 600);
    expect(car.x).toBeGreaterThan(60);
    expect(car.penalties).toBe(1);
    expect(car.elapsed).toBeCloseTo(600 / 60 + PENALTY_SECONDS, 1);
    expect(drive(grid(), { x: 20, z: 0, heading: EAST }, 600).penalties).toBe(0);
  });
  it("routes around banned turns and penalises taking one", () => {
    const data = grid();
    data.restrictions = [["row0", "1-0", "col1", "no"]];
    const graph = buildGraph(data);
    expect(shortestPath(graph, "0-0", "1-1").path.map(id => graph.edges[id].way)).not.toEqual(["row0", "col1"]);
    const challenge = generateChallenge(data, graph, 42);
    let car: Car = { ...createCar(graph, challenge), x: 180, z: 0, y: 0, heading: EAST, vx: 8, vz: 0, speed: 8, phase: "running" };
    const step = () => { car = stepCar(car, throttle, graph, challenge, () => false); };
    for (let i = 0; i < 90; i++) step();
    // Turn south onto the cross street without relying on steering input.
    car = { ...car, x: 200, z: 3, heading: 0, vx: 0, vz: 8, yawRate: 0 };
    for (let i = 0; i < 30; i++) step();
    expect(car.penalties).toBe(1);
    expect(car.notice).toContain("Illegal turn");
  });
  it("stops the car at a bollard across the whole road width", () => {
    const data = grid(); data.barriers = [[200, 0]];
    expect(barrierPosts(data).length).toBeGreaterThan(3);
    const graph = buildGraph(data), challenge = generateChallenge(data, graph, 42);
    const { collides } = prepareBuildings(data);
    expect(collides([200, 3.5], 0)).toBe(true);
    let car: Car = { ...createCar(graph, challenge), x: 180, z: 0, y: 0, heading: EAST, phase: "running" };
    for (let i = 0; i < 300; i++) car = stepCar(car, throttle, graph, challenge, collides);
    expect(car.x).toBeLessThan(200);
  });
});

describe("sightseeing and charger routes", () => {
  const data = grid();
  data.pois = [[0, 0], [2, 0], [2, 2], [4, 2], [4, 4]].map(([x, z], i) => ["museum", x * 200 + 8, z * 200 + 8, `Museum ${i}`]);
  const graph = buildGraph(data);

  it("finishes only after visiting every stop in order", () => {
    const challenge = generateChallenge(data, graph, 7, "tour");
    expect(challenge.id).toMatch(/\.tour$/);
    expect(challenge.checkpoints).toHaveLength(3);
    expect(generateChallenge(data, graph, 7, "tour")).toEqual(challenge);
    const at = (car: Car, node: string): Car => {
      const [x, z] = graph.nodes.get(node) as Point;
      return stepCar({ ...car, x, z, vx: 0, vz: 0, speed: 0 }, { ...throttle, throttle: false }, graph, challenge, () => false);
    };
    let car: Car = { ...createCar(graph, challenge), phase: "running", travelled: 1e4 };
    car = at(car, challenge.end);
    expect(car.phase).toBe("running");
    for (const stop of challenge.checkpoints!) {
      expect(targetNode(car, challenge)).toBe(stop.node);
      car = at(car, stop.node);
    }
    expect(car.phase).toBe("finished");
  });
  it("reports missing coverage when there are no chargers", () => {
    expect(() => generateChallenge(data, graph, 7, "chargers")).toThrow(/chargers/);
  });
});

describe("mapped roofs", () => {
  const square: Point[] = [[0, 0], [10, 0], [10, 6], [0, 6], [0, 0]];
  it("builds a ridge at the mapped height along the long side", () => {
    const roof = roofFor({ "roof:shape": "gabled", "roof:height": "3" }, square, 0, 12)!;
    const geometry = roofGeometry(square, 9, roof);
    geometry.computeBoundingBox();
    expect(geometry.boundingBox!.max.y).toBeCloseTo(12);
    const position = geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) if (position.getY(i) > 11.9) expect(position.getZ(i)).toBeCloseTo(3);
  });
  it("leaves irregular footprints and unmapped shapes flat", () => {
    const corner: Point[] = [[0, 0], [10, 0], [10, 3], [3, 3], [3, 10], [0, 10], [0, 0]];
    expect(roofFor({ "roof:shape": "gabled" }, corner, 0, 12)).toBeNull();
    expect(roofFor({}, square, 0, 12)).toBeNull();
  });
});
