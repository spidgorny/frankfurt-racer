import { describe, expect, it } from "vitest";
import { buildGraph, customChallenge, generateChallenge, shortestPath } from "../src/lib/graph";
import { buildingHeight, hitsBuilding, prepareBuildings } from "../src/lib/buildings";
import { createCar, recoverCar, stepCar } from "../src/lib/driving";
import { grid } from "./fixtures";
import { RULES, STEP, type Challenge, type Point } from "../src/lib/model";

describe("OSM topology and versioned challenges", () => {
  it("uses shared OSM node IDs, not crossing geometry, for road junctions", () => {
    const data = grid();
    data.nodes.aboveA = [200, 400]; data.nodes.aboveB = [600, 400];
    data.roads.push({ id: "bridge", nodes: ["aboveA", "aboveB"], tags: { highway: "residential", bridge: "yes", layer: "1" } });
    const graph = buildGraph(data), bridge = graph.edges.at(-1)!;
    expect(bridge.y).toBe(5);
    expect(graph.component.has("aboveA")).toBe(false);
    expect(shortestPath(graph, "0-0", "aboveB").distance).toBe(Infinity);
  });
  it("ramps up to a land bridge at a drivable grade and keeps building passages flat", () => {
    const data = grid();
    data.roads[0].tags = { highway: "residential", tunnel: "building_passage" };
    data.roads[2].nodes = ["0-1", "1-1"];
    data.roads.push({ id: "flyover", nodes: ["1-1", "2-1"], tags: { highway: "residential", bridge: "yes" } },
      { id: "onward", nodes: ["2-1", "3-1", "4-1"], tags: { highway: "residential" } });
    const graph = buildGraph(data);
    expect(graph.elevations.get("1-1")).toBe(5);
    expect(Math.max(...graph.edges.map(e => Math.abs(e.y2 - e.y) / e.length))).toBeLessThanOrEqual(.0601);
    expect(graph.elevations.get("0-0")).toBe(0);
  });
  it("keeps river bridges at street level and stops cars driving into the water", () => {
    const data = grid();
    data.roads.find(r => r.id === "row0")!.tags.bridge = "yes";
    data.water = [{ outer: [[50, -100], [150, -100], [150, 100], [50, 100], [50, -100]], holes: [] }];
    const graph = buildGraph(data), challenge = generateChallenge(data, graph, 42);
    expect(graph.elevations.get("0-0")).toBe(0);
    const drive = (z: number) => {
      let car: ReturnType<typeof createCar> = { ...createCar(graph, challenge), x: 20, z, y: 0, heading: Math.PI / 2, phase: "running" };
      for (let i = 0; i < 600; i++) car = stepCar(car, { throttle: true, brake: false, left: false, right: false }, graph, challenge, () => false);
      return car.x;
    };
    expect(drive(40)).toBeLessThan(50.5);
    expect(drive(0)).toBeGreaterThan(150);
  });
  it("excludes disconnected islands, private roads and dangling node references", () => {
    const data = grid();
    data.nodes.islandA = [2000, 2000]; data.nodes.islandB = [2100, 2100];
    data.roads.push({ id: "island", nodes: ["islandA", "islandB"], tags: { highway: "residential" } });
    data.roads.push({ id: "private", nodes: ["0-0", "islandA"], tags: { highway: "residential", access: "private" } });
    expect(buildGraph(data).component.has("islandA")).toBe(false);
    data.roads.push({ id: "broken", nodes: ["0-0", "missing"], tags: { highway: "residential" } });
    expect(() => buildGraph(data)).toThrow("Missing OSM node");
  });
  it("closes roads for conditional access only, not for speed or parking conditions", () => {
    const data = grid();
    data.roads[0].tags = { highway: "residential", "maxspeed:conditional": "30 @ (22:00-06:00)",
      "parking:both:fee:conditional": "yes @ (Mo-Fr)" };
    data.roads[1].tags = { highway: "residential", "motor_vehicle:conditional": "no @ (07:00-09:00)" };
    const ways = new Set(buildGraph(data).edges.map(e => e.way));
    expect(ways.has(data.roads[0].id)).toBe(true);
    expect(ways.has(data.roads[1].id)).toBe(false);
  });
  it("honours oneway, reverse oneway, roundabouts and specific access overrides", () => {
    const data = grid();
    data.roads[0].tags.oneway = "-1";
    data.roads[1].tags.junction = "roundabout";
    data.roads[2].tags = { highway: "residential", access: "private", motorcar: "yes" };
    const graph = buildGraph(data);
    const reverse = graph.edges.find(e => e.a === "0-0" && e.b === "1-0")!;
    expect(reverse.forward).toBe(false); expect(reverse.backward).toBe(true);
    expect(graph.adj.get("0-0")?.some(l => l.to === "1-0")).toBe(false);
    expect(graph.edges.find(e => e.a === "0-0" && e.b === "0-1")?.backward).toBe(false);
    expect(graph.edges.some(e => e.a === "0-1" && e.b === "1-1")).toBe(true);
  });
  it("makes reproducible challenges with a genuinely different reachable edge sequence", () => {
    const data = grid(), graph = buildGraph(data), a = generateChallenge(data, graph, 42);
    expect(generateChallenge(data, graph, 42)).toEqual(a);
    const primary = shortestPath(graph, a.start, a.end);
    const alternate = shortestPath(graph, a.start, a.end, primary.path[Math.floor(primary.path.length / 2)]);
    expect(a.shortest).toBeGreaterThanOrEqual(600); expect(Number.isFinite(alternate.distance)).toBe(true);
    expect(alternate.path).not.toEqual(primary.path); expect(a.id).toContain(data.version);
  });
  it("rejects data without alternate-route junctions", () => {
    const data = grid(); data.roads = [data.roads[0]];
    expect(() => generateChallenge(data, buildGraph(data), 42)).toThrow("alternate-route");
  });
});

describe("building height, parts and collisions", () => {
  it("uses explicit meters/feet, levels and roof heights before a deterministic 12m default", () => {
    expect(buildingHeight({ height: "60 ft" }).height).toBeCloseTo(18.288);
    expect(buildingHeight({ "building:levels": "5", "roof:height": "3" }).height).toBe(18);
    expect(buildingHeight({ height: "not mapped" }).height).toBe(12);
    expect(buildingHeight({ height: "10", min_height: "20" }).minHeight).toBe(9);
  });
  it("preserves holes and elevated parts when checking simplified footprint collisions", () => {
    const poly = { outer: [[0, 0], [30, 0], [30, 30], [0, 30], [0, 0]] as [number, number][],
      holes: [[[10, 10], [20, 10], [20, 20], [10, 20], [10, 10]]] as [number, number][][] };
    const b = { id: "w1", tags: {}, height: 12, minHeight: 4, polygons: [poly] };
    expect(hitsBuilding([5, 5], 0, b)).toBe(false); expect(hitsBuilding([5, 5], 4, b)).toBe(true);
    expect(hitsBuilding([15, 15], 4, b)).toBe(false); expect(hitsBuilding([-1, 15], 4, b)).toBe(true);
    const data = grid();
    data.buildings = [{ id: "w1", tags: { building: "yes" }, polygons: [poly] },
      { id: "w2", tags: { "building:part": "yes", height: "45" }, polygons: [{ ...poly, holes: [] }] }];
    const prepared = prepareBuildings(data);
    expect(prepared.buildings.map(b => b.id)).toEqual(["w2"]); expect(prepared.collides([5, 5], 0)).toBe(true);
  });
  it("ignores building parts without a mapped height and keeps their outline", () => {
    const square = (from: number, to: number) => [{
      outer: [[from, -5], [to, -5], [to, 5], [from, 5], [from, -5]] as Point[], holes: [] as Point[][] }];
    const data = grid();
    data.buildings = [{ id: "outline", tags: { building: "yes" }, polygons: square(20, 40) },
      { id: "inner", tags: { "building:part": "yes" }, polygons: square(25, 30) },
      { id: "overStreet", tags: { "building:part": "yes" }, polygons: square(100, 140) }];
    expect(prepareBuildings(data).buildings.map(b => b.id)).toEqual(["outline"]);
    expect(buildGraph(data, prepareBuildings(data).collides).edges.find(e => e.a === "0-0" && e.b === "1-0")!.enabled).toBe(false);
    data.buildings = data.buildings.slice(2);
    expect(buildGraph(data, prepareBuildings(data).collides).edges.every(e => e.enabled)).toBe(true);
  });
  it("lets a road bridge run over its piers mapped as buildings", () => {
    const data = grid();
    data.buildings = [{ id: "pier", tags: { building: "service" },
      polygons: [{ outer: [[20, -15], [26, -15], [26, 15], [20, 15], [20, -15]], holes: [] }] }];
    expect(prepareBuildings(data).collides([23, 0], 0)).toBe(true);
    data.roads.filter(r => r.nodes.includes("0-0") && r.nodes.includes("1-0")).forEach(r => { r.tags.bridge = "yes"; });
    expect(prepareBuildings(data).collides([23, 0], 0)).toBe(false);
  });
  it("keeps one-way streets whose legal way back leaves the map", () => {
    const data = grid();
    data.nodes.exit = [1200, 0];
    data.roads.push({ id: "out", nodes: ["4-0", "exit"], tags: { highway: "residential", oneway: "yes" } });
    const graph = buildGraph(data);
    expect(graph.component.has("exit")).toBe(true);
    const picked = customChallenge(data, graph, "exit", "0-0");
    expect(picked.shortest).toBe(1200);
    expect(createCar(graph, picked).heading).toBeCloseTo(-Math.PI / 2);
  });
  it("orients collision normals into courtyards and ignores elevated buildings", () => {
    const data = grid();
    data.buildings = [{ id: "courtyard", tags: { building: "yes" }, polygons: [{
      outer: [[100, 100], [130, 100], [130, 130], [100, 130], [100, 100]],
      holes: [[[110, 110], [120, 110], [120, 120], [110, 120], [110, 110]]]
    }] }];
    const { contactNormal } = prepareBuildings(data);
    expect(contactNormal([110.8, 115], 0, [111.2, 115])).toEqual([1, 0]);
    expect(contactNormal([110.8, 115], 20, [111.2, 115])).toBeNull();
  });
});

describe("fixed-step driving", () => {
  const input = { throttle: true, brake: false, left: false, right: false };
  function setup() {
    const graph = buildGraph(grid());
    const challenge: Challenge = { id: "test", seed: 1, snapshot: "test", rules: RULES,
      start: "0-0", end: "4-0", shortest: 800, alternate: 1200, minimumDistance: 800 };
    return { graph, challenge };
  }
  it("accelerates, finishes by destination proximity and freezes the finished clock", () => {
    const { graph, challenge } = setup();
    let car = { ...createCar(graph, challenge), phase: "running" as const };
    // Test road is a straight line on +x, including transitions over multiple OSM nodes.
    car.heading = Math.PI / 2;
    let current: ReturnType<typeof createCar> = car;
    for (let i = 0; i < 3600 && current.phase !== "finished"; i++) current = stepCar(current, input, graph, challenge, () => false);
    expect(current.phase).toBe("finished"); expect(current.travelled).toBeGreaterThan(780);
    expect(stepCar(current, input, graph, challenge, () => false).elapsed).toBe(current.elapsed);
  });
  it("leaves a narrow road freely instead of treating its edges as barriers", () => {
    const { graph, challenge } = setup();
    graph.edges.forEach(edge => { edge.width = 3; });
    const car = { ...createCar(graph, challenge), phase: "running" as const, speed: 20, vx: 14, vz: 14, heading: Math.PI / 4 };
    let current: ReturnType<typeof createCar> = car;
    for (let i = 0; i < 120; i++) current = stepCar(current, input, graph, challenge, () => false);
    expect(current.x).toBeGreaterThan(30); expect(current.z).toBeGreaterThan(30);
    expect(current.y).toBe(0);
  });
  it("drives through an open gap between real footprint collisions and slides along a wall", () => {
    const data = grid();
    data.buildings = [70, 110].map((x, i) => ({ id: `wall${i}`, tags: { building: "yes" },
      polygons: [{ outer: [[x, 70], [x + 20, 70], [x + 20, 140], [x, 140], [x, 70]], holes: [] }] }));
    const buildings = prepareBuildings(data), graph = buildGraph(data, buildings.collides);
    const { challenge } = setup();
    let car: ReturnType<typeof createCar> = { ...createCar(graph, challenge), phase: "running", x: 100, z: 80, heading: 0, speed: 20, vz: 20 };
    for (let i = 0; i < 120; i++) car = stepCar(car, input, graph, challenge, buildings.collides);
    expect(car.z).toBeGreaterThan(120); expect(car.hits).toBe(0);
    car = { ...car, x: 0, z: 0, vx: 14, vz: 14, heading: Math.PI / 4 };
    for (let i = 0; i < 120; i++) car = stepCar(car, input, graph, challenge, p => p[0] > 10);
    expect(car.x).toBeLessThanOrEqual(10); expect(car.z).toBeGreaterThan(12); expect(car.hits).toBeGreaterThan(0);
    expect(recoverCar({ ...car, elapsed: 9 }, graph)).toMatchObject({ elapsed: 12, vx: 0, vz: 0, speed: 0 });
  });
  it("ricochets off a building without discarding wall-parallel velocity", () => {
    const data = grid(), { challenge } = setup();
    data.buildings = [{ id: "wall", tags: { building: "yes" }, polygons: [{
      outer: [[100, 50], [130, 50], [130, 250], [100, 250], [100, 50]], holes: []
    }] }];
    const buildings = prepareBuildings(data), graph = buildGraph(data);
    const drive = (vx: number, vz: number) => stepCar({
      ...createCar(graph, challenge), phase: "running", x: 98.85, z: 120,
      heading: Math.atan2(vx, vz), vx, vz, speed: Math.hypot(vx, vz)
    }, { ...input, throttle: false }, graph, challenge, buildings.collides, STEP, buildings.contactNormal);
    const headOn = drive(15, 0), glancing = drive(8, 15);
    expect(headOn.vx).toBeLessThan(-2);
    expect(glancing.vx).toBeLessThan(0);
    expect(glancing.vz).toBeGreaterThan(10);
    expect(buildings.collides([headOn.x, headOn.z], headOn.y)).toBe(false);
    expect(buildings.collides([glancing.x, glancing.z], glancing.y)).toBe(false);
    let sliding = glancing;
    for (let i = 0; i < 60; i++) {
      sliding = stepCar(sliding, input, graph, challenge, buildings.collides, STEP, buildings.contactNormal);
      expect(buildings.collides([sliding.x, sliding.z], sliding.y)).toBe(false);
    }
    expect(sliding.z).toBeGreaterThan(130);
    expect(sliding.speed).toBeGreaterThan(5);
    for (let i = 0; i < 180 && sliding.speed > .5; i++)
      sliding = stepCar(sliding, { ...input, throttle: false, brake: true }, graph, challenge,
        buildings.collides, STEP, buildings.contactNormal);
    expect(sliding.speed).toBeLessThan(.5);
  });
  it("slides along diagonal facades using the wall normal", () => {
    const data = grid(), { challenge } = setup();
    const outer: Point[] = [[100, 100], [200, 0], [230, 30], [130, 130], [100, 100]];
    data.buildings = [{ id: "diagonal", tags: { building: "yes" }, polygons: [{ outer, holes: [] }] }];
    const buildings = prepareBuildings(data), graph = buildGraph(data);
    const vx = 22 / Math.SQRT2, vz = -2 / Math.SQRT2;
    let car = stepCar({ ...createCar(graph, challenge), phase: "running", x: 99.15, z: 99.15,
      heading: Math.atan2(vx, vz), vx, vz, speed: Math.hypot(vx, vz) },
    { ...input, throttle: false }, graph, challenge, buildings.collides, STEP, buildings.contactNormal);
    expect((car.vx + car.vz) / Math.SQRT2).toBeLessThan(-1);
    expect((car.vx - car.vz) / Math.SQRT2).toBeGreaterThan(8);
    for (let i = 0; i < 30; i++) {
      car = stepCar(car, { ...input, throttle: false }, graph, challenge, buildings.collides, STEP, buildings.contactNormal);
      expect(buildings.collides([car.x, car.z], car.y)).toBe(false);
    }
    expect(car.x - car.z).toBeGreaterThan(3);
  });
  it("engages reverse from standstill, steers backwards and returns to drive", () => {
    const { graph, challenge } = setup();
    graph.edges.forEach(edge => { edge.backward = false; });
    let car: ReturnType<typeof createCar> = { ...createCar(graph, challenge), phase: "running", heading: Math.PI / 2, x: 100 };
    const run = (frames: number, controls: Partial<typeof input>) => {
      for (let i = 0; i < frames; i++)
        car = stepCar(car, { ...input, throttle: false, ...controls }, graph, challenge, () => false);
    };
    run(90, { brake: true });
    expect(car.gear).toBe("R"); expect(car.x).toBeLessThan(98.5); expect(car.speed).toBeLessThan(-2);
    const heading = car.heading;
    run(40, { brake: true, left: true });
    expect(car.heading).toBeLessThan(heading - .1);
    run(200, { throttle: true });
    expect(car.gear).toBe("D"); expect(car.speed).toBeGreaterThan(2);
  });
  it("cannot pivot on the spot and understeers within the tyre grip limit", () => {
    const { graph, challenge } = setup();
    let car: ReturnType<typeof createCar> = { ...createCar(graph, challenge), phase: "running", heading: 0 };
    for (let i = 0; i < 60; i++) car = stepCar(car, { ...input, throttle: false, left: true }, graph, challenge, () => false);
    expect(car.heading).toBe(0); expect(car.steer).toBeGreaterThan(.5);
    car = { ...car, heading: Math.PI / 2, x: 100, vx: 30, speed: 30, steer: 0 };
    for (let i = 0; i < 60; i++) car = stepCar(car, { ...input, left: true }, graph, challenge, () => false);
    expect(Math.abs(car.yawRate * car.speed)).toBeLessThan(12);
    expect(car.yawRate).toBeGreaterThan(.15); expect(car.ay).toBeGreaterThan(3);
  });
  it("brakes to a stop without creeping and settles when released", () => {
    const { graph, challenge } = setup();
    let car: ReturnType<typeof createCar> = { ...createCar(graph, challenge), phase: "running", heading: Math.PI / 2, vx: 20, speed: 20 };
    for (let i = 0; i < 600 && car.speed > .3; i++) car = stepCar(car, { ...input, throttle: false, brake: true }, graph, challenge, () => false);
    expect(car.elapsed).toBeLessThan(3);
    for (let i = 0; i < 120; i++) car = stepCar(car, { ...input, throttle: false }, graph, challenge, () => false);
    expect(car.speed).toBe(0); expect(car.yawRate).toBe(0); expect(car.gear).toBe("D");
  });
  it("does not slide in a full-throttle corner without the handbrake", () => {
    const { graph, challenge } = setup();
    let car: ReturnType<typeof createCar> = { ...createCar(graph, challenge), phase: "running", speed: 12, vx: 12, heading: Math.PI / 2 };
    for (let i = 0; i < 90; i++) {
      car = stepCar(car, { ...input, left: true }, graph, challenge, () => false);
      expect(Math.abs(car.vx * Math.cos(car.heading) - car.vz * Math.sin(car.heading))).toBeLessThan(2);
    }
  });
  it("quickly regains grip after a sideways slide without stopping forward motion", () => {
    const { graph, challenge } = setup();
    let car: ReturnType<typeof createCar> = { ...createCar(graph, challenge), phase: "running",
      x: 300, z: 300, heading: 0, speed: Math.hypot(8, 18), vx: 8, vz: 18 };
    for (let i = 0; i < 30; i++) car = stepCar(car, { ...input, throttle: false }, graph, challenge, () => false);
    expect(Math.abs(car.vx * Math.cos(car.heading) - car.vz * Math.sin(car.heading))).toBeLessThan(1.5);
    expect(car.speed).toBeGreaterThan(10);
  });
  it("retains lateral momentum while drifting and regains grip after release", () => {
    const { graph, challenge } = setup();
    const start: ReturnType<typeof createCar> = { ...createCar(graph, challenge), phase: "running", speed: 20, vx: 20, heading: Math.PI / 2 };
    let grip = start, drift = start;
    for (let i = 0; i < 30; i++) {
      grip = stepCar(grip, { ...input, left: true }, graph, challenge, () => false);
      drift = stepCar(drift, { ...input, left: true, handbrake: true }, graph, challenge, () => false);
    }
    const slip = (c: typeof drift) => Math.abs(c.vx * Math.cos(c.heading) - c.vz * Math.sin(c.heading));
    expect(slip(drift)).toBeLessThan(2.5);
    expect(slip(drift)).toBeGreaterThan(slip(grip) * 2);
    expect(drift.drifting).toBe(true);
    const before = slip(drift);
    for (let i = 0; i < 100; i++) drift = stepCar(drift, { ...input, throttle: false }, graph, challenge, () => false);
    expect(slip(drift)).toBeLessThan(before / 10); expect(drift.drifting).toBe(false);
  });
  it("keeps cars inside the city bounds and does not snap onto an overhead bridge", () => {
    const { graph, challenge } = setup();
    let car: ReturnType<typeof createCar> = { ...createCar(graph, challenge), phase: "running", heading: Math.PI / 2,
      x: graph.bounds.maxX - 1.2, vx: 20, speed: 20 };
    car = stepCar(car, input, graph, challenge, () => false);
    expect(car.x).toBeLessThan(graph.bounds.maxX - 1.1); expect(car.vx).toBe(0);
    graph.edges.forEach(edge => { edge.y = edge.y2 = 6; });
    car = stepCar({ ...car, x: 10, z: 0, y: 0, vx: 20 }, input, graph, challenge, () => false);
    expect(car.y).toBe(0);
  });
  it("finishes a direct open-space shortcut without requiring road mileage or an incident edge", () => {
    const { graph, challenge } = setup();
    const shortcut = { ...challenge, end: "4-4", shortest: 1600, minimumDistance: Math.hypot(800, 800) };
    let car: ReturnType<typeof createCar> = { ...createCar(graph, shortcut), phase: "running", heading: Math.PI / 4 };
    for (let i = 0; i < 3600 && car.phase !== "finished"; i++) car = stepCar(car, input, graph, shortcut, () => false);
    expect(car.phase).toBe("finished"); expect(car.travelled).toBeLessThan(shortcut.shortest * .75);
  });
  it("does not award a finish at a different elevation or before travelling the course", () => {
    const { graph, challenge } = setup();
    let car = { ...createCar(graph, challenge), x: 800, phase: "running" as const };
    expect(stepCar(car, { ...input, throttle: false }, graph, challenge, () => false).phase).toBe("running");
    car = { ...car, y: 6, travelled: 800 };
    expect(stepCar(car, { ...input, throttle: false }, graph, challenge, () => false).phase).toBe("running");
  });
});
