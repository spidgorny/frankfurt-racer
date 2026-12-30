import { describe, expect, it } from "vitest";
import { buildGraph, cellKey, project } from "../src/lib/graph";
import { occluders, prepareBuildings } from "../src/lib/buildings";
import { minimapView } from "../src/game/minimap";
import { placeObject } from "../src/game/props";
import { streetSigns } from "../src/game/labels";
import { facadeSigns, roofedEdges } from "../src/game/city";
import { grid } from "./fixtures";
import { Mesh, MeshStandardMaterial, Scene, Vector3 } from "three";
import { roadMatrix } from "../src/game/roadMeshes";
import { createBuildings } from "../src/game/buildingLayer";

describe("sloping road geometry", () => {
  const base = buildGraph(grid()).edges[0];
  it("keeps the width horizontal and the top upright for every heading, uphill and downhill", () => {
    for (const [dx, dz] of [[1, -100], [-1, -100], [0, -100], [100, 0], [100, 100], [-100, 100], [0, 100], [-100, -100]]) {
      for (const rise of [-8, -1, 0, 1, 8]) {
        const edge = { ...base, p: [50, 20] as [number, number], q: [50 + dx, 20 + dz] as [number, number], y: 3, y2: 3 + rise };
        const matrix = roadMatrix(edge, 8, .02);
        const across = new Vector3().setFromMatrixColumn(matrix, 0).normalize();
        const up = new Vector3().setFromMatrixColumn(matrix, 1).normalize();
        const along = new Vector3().setFromMatrixColumn(matrix, 2).normalize();
        expect(across.y).toBeCloseTo(0, 10);
        expect(up.y).toBeGreaterThan(.99);
        expect(along.dot(new Vector3(dx, rise, dz).normalize())).toBeCloseTo(1, 10);
      }
    }
  });
  it("meets the road endpoint heights without changing the existing overlap or offsets", () => {
    const edge = { ...base, p: [0, 0] as [number, number], q: [1, -100] as [number, number], y: 2, y2: 10 };
    const length = Math.hypot(1, 8, 100), matrix = roadMatrix(edge, 8, .02);
    for (const [sign, point, height] of [[-1, edge.p, edge.y], [1, edge.q, edge.y2]] as const) {
      const end = new Vector3(0, 0, sign * length / (2 * (length + .2))).applyMatrix4(matrix);
      expect(end.x).toBeCloseTo(point[0], 10);
      expect(end.z).toBeCloseTo(point[1], 10);
      expect(end.y).toBeCloseTo(height + .02, 10);
    }
  });
});

describe("city view aids", () => {
  it("mounts place names outside the nearest wall, stacking shared fronts and skipping unfit ones", () => {
    const data = grid();
    const ring: [number, number][] = [[100, 40], [120, 40], [120, 60], [100, 60], [100, 40]];
    data.buildings = [{ id: "shop", tags: { height: "5" }, polygons: [{ outer: ring, holes: [] }] }];
    const { buildings, cells } = prepareBuildings(data);
    const signs = facadeSigns(buildings, cells, [
      ["business", 110, 42, "Bakery"], ["business", 110, 42, "Florist"],
      ["business", 110, 42, "Around the corner"], ["business", 500, 500, "Nowhere near"]
    ]);
    expect(signs.map(s => s.text)).toEqual(["Bakery", "Florist", "Around the corner"]);
    expect(signs[0].z).toBeLessThan(40);
    expect([signs[0].nx + 0, signs[0].nz]).toEqual([0, -1]);
    expect(signs[1].y).toBeGreaterThan(signs[0].y);
    expect(signs[2].nz + 0).toBe(0);
  });
  it("mounts landmark names as well as museums and businesses", () => {
    const data = grid();
    const ring: [number, number][] = [[100, 40], [120, 40], [120, 60], [100, 60], [100, 40]];
    data.buildings = [{ id: "hall", tags: { height: "12" }, polygons: [{ outer: ring, holes: [] }] }];
    const { buildings, cells } = prepareBuildings(data);
    expect(facadeSigns(buildings, cells, [["landmark", 110, 42, "Old Hall"]]).map(s => s.text)).toEqual(["Old Hall"]);
  });
  it("roofs only tunnel sections deep enough for the car", () => {
    const edge = buildGraph(grid()).edges[0];
    const at = (tunnel: boolean, y: number, y2: number) => ({ ...edge, tunnel, y, y2 });
    expect(roofedEdges([at(true, -5, -4), at(true, -5, -1), at(false, -5, -5)])).toHaveLength(1);
  });
  it("picks out only the buildings between the camera and the car", () => {
    const data = grid();
    const square = (x: number, z: number): [number, number][] => [[x, z], [x + 20, z], [x + 20, z + 20], [x, z + 20]];
    data.buildings = [
      { id: "blocking", tags: { height: "30" }, polygons: [{ outer: square(90, 60), holes: [] }] },
      { id: "beside", tags: { height: "30" }, polygons: [{ outer: square(150, 60), holes: [] }] },
      { id: "low", tags: { height: "3" }, polygons: [{ outer: square(90, 30), holes: [] }] }
    ];
    const hidden = occluders(prepareBuildings(data).cells, { x: 100, y: 40, z: 120 }, { x: 100, y: 0, z: 10 }, 0);
    expect([...hidden.keys()]).toEqual(["blocking"]);
    expect(hidden.get("blocking")).toBe(1);
  });
  it("fades continuously with distance from the camera and restores opacity when it moves away", () => {
    const data = grid();
    data.buildings = [{ id: "wall", tags: { height: "30" }, polygons: [{
      outer: [[90, 60], [110, 60], [110, 80], [90, 80]], holes: []
    }] }];
    const prepared = prepareBuildings(data), scene = new Scene(), layer = createBuildings(scene, prepared);
    layer.build();
    const car = { x: 150, y: 0, z: 70, heading: 0 };
    const at = (x: number) => new Vector3(x, 10, 70);
    expect(occluders(prepared.cells, at(130), car, 0).has("wall")).toBe(false);
    const mid = occluders(prepared.cells, at(116), car, 0).get("wall")!;
    const near = occluders(prepared.cells, at(114), car, 0).get("wall")!;
    expect(mid).toBeGreaterThan(0); expect(near).toBeGreaterThan(mid); expect(near).toBeLessThan(1);
    layer.reveal(at(116), car, () => {});
    const ghost = scene.children.find(object => object instanceof Mesh) as Mesh;
    const material = ghost.material as MeshStandardMaterial;
    const middleOpacity = material.opacity;
    expect(middleOpacity).toBeGreaterThan(.14); expect(middleOpacity).toBeLessThan(1);
    expect(ghost.geometry.hasAttribute("facade")).toBe(true);
    expect(ghost.geometry.hasAttribute("style")).toBe(true);
    layer.reveal(at(112), car, () => {});
    expect(material.opacity).toBeCloseTo(.14);
    layer.reveal(at(116), car, () => {});
    expect(material.opacity).toBeCloseTo(middleOpacity);
    layer.reveal(at(130), car, () => {});
    expect(ghost.visible).toBe(false);
    const lod = scene.children.find(object => object.type === "LOD")!;
    for (const mesh of lod.children.filter(object => object instanceof Mesh))
      expect(Array.from((mesh as Mesh).geometry.getAttribute("hidden").array).every(value => value === 0)).toBe(true);
    layer.dispose();
  });
  it("respects courtyard holes and distance above roofs when fading nearby buildings", () => {
    const data = grid();
    data.buildings = [{ id: "courtyard", tags: { height: "10" }, polygons: [{
      outer: [[0, 0], [100, 0], [100, 100], [0, 100]],
      holes: [[[20, 20], [80, 20], [80, 80], [20, 80]]]
    }] }];
    const { cells } = prepareBuildings(data);
    const camera = { x: 50, y: 5, z: 50 };
    expect(occluders(cells, camera, camera, 0).size).toBe(0);
    expect(occluders(cells, { ...camera, x: 25 }, { ...camera, x: 25 }, 0).get("courtyard")).toBeGreaterThan(0);
    expect(occluders(cells, { x: 10, y: 30, z: 10 }, { x: 10, y: 30, z: 10 }, 0).size).toBe(0);
  });
  it("softens the edge of the sight line instead of snapping when it touches a wall", () => {
    const data = grid();
    data.buildings = [{ id: "wall", tags: { height: "30" }, polygons: [{
      outer: [[90, 60], [110, 60], [110, 80], [90, 80]], holes: []
    }] }];
    const { cells } = prepareBuildings(data);
    const amount = (x: number) => occluders(cells, { x, y: 20, z: 120 }, { x, y: 0, z: 10 }, 0).get("wall") ?? 0;
    expect(amount(115)).toBe(0);
    expect(amount(114)).toBeGreaterThan(0);
    expect(amount(113)).toBeGreaterThan(amount(114));
    expect(amount(113)).toBeLessThan(1);
    expect(amount(110)).toBe(1);
  });
  it("zooms the minimap in as the car closes on the destination, keeping both framed", () => {
    const bounds = { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 };
    expect(minimapView(bounds, [-900, -900], [900, 900]).span).toBe(2000);
    const near = minimapView(bounds, [850, 900], [950, 900]);
    expect(near.span).toBeLessThan(300);
    for (const x of [850, 950]) expect(Math.abs(x - near.x)).toBeLessThan(near.span / 2);
    expect(near.x + near.span / 2).toBeLessThanOrEqual(1000);
  });
  it("moves roadside furniture off the carriageway and keeps crossings on it", () => {
    const graph = buildGraph(grid()), edge = graph.edges[0];
    const x = (edge.p[0] + edge.q[0]) / 2, z = (edge.p[1] + edge.q[1]) / 2;
    const signal = placeObject(graph, "signal", x, z)!, crossing = placeObject(graph, "crossing", x, z)!;
    expect(Math.hypot(signal.x - x, signal.z - z)).toBeGreaterThan(edge.width / 2);
    expect([crossing.x, crossing.z]).toEqual([x, z]);
    const data = grid();
    data.water = [{ outer: [[-50, -50], [850, -50], [850, 50], [-50, 50], [-50, -50]], holes: [] }];
    expect(placeObject(buildGraph(data), "lamp", 100, 30)).toBeNull();
  });
  it("places stable named signs beside real intersections, including one-way roads", () => {
    const data = grid();
    data.roads.forEach((road, i) => { road.tags.name = `Street ${i}`; });
    data.roads[2].tags.oneway = "yes";
    const graph = buildGraph(data), signs = streetSigns(graph, () => false);
    const intersection = signs.filter(sign => sign.junction === "1-1");
    expect(intersection.map(sign => sign.name).sort()).toEqual(["Street 2", "Street 3"]);
    expect(streetSigns(graph, () => false)).toEqual(signs);
    for (const sign of signs) {
      const node = graph.nodes.get(sign.junction)!;
      expect(Math.hypot(sign.point[0] - node[0], sign.point[1] - node[1])).toBeLessThan(20);
      for (const edge of graph.cells.get(cellKey(...sign.point)) ?? [])
        expect(project(sign.point, edge).distance).toBeGreaterThanOrEqual(edge.width / 2 + .6);
    }
    expect(streetSigns(graph, () => true)).toEqual([]);
  });
  it("does not mistake disconnected geometric crossings for intersections", () => {
    const data = grid();
    data.nodes.aboveA = [100, 100]; data.nodes.aboveB = [300, 100];
    data.roads.push({ id: "bridge", nodes: ["aboveA", "aboveB"], tags: {
      highway: "residential", bridge: "yes", name: "Separate bridge"
    } });
    expect(streetSigns(buildGraph(data), () => false).some(sign => sign.name === "Separate bridge")).toBe(false);
  });
});
