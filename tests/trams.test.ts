import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { prepareBuildings } from "../src/lib/buildings";
import { createCar } from "../src/lib/driving";
import { buildGraph, generateChallenge } from "../src/lib/graph";
import { Point, snapshotSchema } from "../src/lib/model";
import { boxDistance, createTraffic, pushOut } from "../src/lib/traffic";
import { TRAM_DWELL, TRAM_SPEED, TramFile, distanceAt, prepareRoutes, tramPlatforms, tramsAt, PLATFORM_OFFSET } from "../src/lib/trams";

const read = (name: string) => JSON.parse(readFileSync(new URL(`../public/data/${name}.json`, import.meta.url), "utf8"));
const data = snapshotSchema.parse(read("frankfurt"));
const buildings = prepareBuildings(data), graph = buildGraph(data, buildings.collides);
const routes = prepareRoutes(read("trams") as TramFile, data.origin);
const challenge = generateChallenge(data, graph, 7);

describe("trams", () => {
  it("cover the Frankfurt lines, waiting at each stop and never jumping", () => {
    const refs = new Set(routes.map(route => route.ref));
    for (const ref of ["11", "12", "14", "15", "16", "17", "18", "19", "20", "21"]) expect(refs).toContain(ref);
    const route = routes.find(r => r.ref === "16")!;
    const [first] = route.legs;
    expect(distanceAt(route, 0)).toBe(first.from);
    expect(distanceAt(route, TRAM_DWELL - .1)).toBe(first.from);
    expect(distanceAt(route, first.arrive + TRAM_DWELL / 2)).toBe(first.to);
    let last = distanceAt(route, 0);
    for (let t = .5; t <= route.trip; t += .5) {
      const now = distanceAt(route, t);
      expect(now - last).toBeGreaterThanOrEqual(-1e-6);
      expect(now - last).toBeLessThanOrEqual(TRAM_SPEED * .5 + 1e-6);
      last = now;
    }
  });

  it("give each direction its own platform beside the track, once", () => {
    const route = routes.find(r => r.ref === "16")!, platforms = tramPlatforms([route], graph);
    expect(tramPlatforms([route, route], graph)).toEqual(platforms);
    expect(platforms.length).toBeGreaterThan(5);
    for (const platform of platforms) {
      // Stepping back to the left of travel lands on the track.
      const x = platform.x + Math.cos(platform.heading) * PLATFORM_OFFSET;
      const z = platform.z - Math.sin(platform.heading) * PLATFORM_OFFSET;
      const off = Math.min(...route.line.slice(1).map((b, i) => {
        const a = route.line[i], dx = b[0] - a[0], dz = b[1] - a[1];
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
        return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
      }));
      expect(off).toBeLessThan(.5);
    }
  });

  it("drive past a point at the same moment for every player", () => {
    const route = routes.find(r => r.ref === "16")!, at: Point = route.line[Math.floor(route.line.length / 2)];
    const seen = Array.from({ length: 30 }, (_, i) => tramsAt(routes, i * 20, at, 300)).find(trams => trams.length)!;
    expect(seen).toBeDefined();
    const time = Array.from({ length: 30 }, (_, i) => i * 20).find(t => tramsAt(routes, t, at, 300).length)!;
    expect(tramsAt(routes, time, at, 300)).toEqual(seen);
  });
});

describe("traffic", () => {
  const start = graph.nodes.get(challenge.start)!;
  const settle = () => {
    const traffic = createTraffic([], [start]);
    for (let i = 0; i < 60; i++) traffic.at(graph, start, 20, buildings.collides);
    return traffic;
  };

  it("fills the streets with moving and parked cars that stay out of buildings", () => {
    const traffic = settle(), now = traffic.at(graph, start, 20, buildings.collides);
    expect(now.moving.length).toBeGreaterThan(10);
    expect(now.parked.length).toBeGreaterThan(40);
    for (const car of now.parked) {
      expect(buildings.collides([car.x, car.z], car.y)).toBe(false);
      expect(Math.hypot(car.x - start[0], car.z - start[1])).toBeGreaterThanOrEqual(25);
    }
    const later = traffic.at(graph, start, 21, buildings.collides);
    expect(later.moving.some((car, i) => Math.hypot(car.x - now.moving[i]?.x, car.z - now.moving[i]?.z) > 5)).toBe(true);
    expect(settle().at(graph, start, 20, buildings.collides)).toEqual(now);
  });

  it("pushes the player out of a vehicle and takes the closing speed", () => {
    const car = { ...createCar(graph, challenge), x: 0, z: 2.6, y: 0, vx: 0, vz: -10, heading: Math.PI, speed: 10, phase: "running" as const };
    const box = { x: 0, y: 0, z: 0, heading: 0, halfLength: 2, halfWidth: 1, vx: 0, vz: 0 };
    const pushed = pushOut(car, [box], () => true);
    expect(boxDistance([pushed.x, pushed.z], box)).toBeGreaterThanOrEqual(1.1);
    expect(pushed.vz).toBeGreaterThanOrEqual(0);
    expect(pushed.hits).toBe(car.hits + 1);
    expect(pushOut(car, [{ ...box, y: 5 }], () => true)).toBe(car);
    // Against a wall it stays put rather than being shoved through.
    expect(pushOut(car, [box], () => false).z).toBe(car.z);
  });
});
