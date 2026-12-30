import * as THREE from "three";
import { Edge, Graph } from "@/lib/graph";
import { Point } from "@/lib/model";
import { Rect, inRect, rectGap } from "@/lib/region";
import { createDrivingGraph, localProjection, tileRect } from "@/lib/tileWorld";
import { OsmTile } from "@/lib/tiles";
import { assetPath } from "@/lib/runtime";
import { createBuildings } from "./buildingLayer";
import { createStreetLabels } from "./labels";
import { createRoadMeshes } from "./roadMeshes";
import { texturize } from "./surfaces";

const LOAD_WITHIN = 650, DRAW_WITHIN = 1800, PARALLEL = 2;

type Merged = ReturnType<ReturnType<typeof createDrivingGraph>["merge"]>;
type Tile = {
  x: number; y: number; rect: Rect; merged?: Merged; group?: THREE.Group; ready: boolean; retryAt?: number;
  buildings?: ReturnType<typeof createBuildings>; labels?: ReturnType<typeof createStreetLabels>;
};

export type TileOptions = {
  base: Graph; origin: Point; covered: Rect[]; knownBuildings: string[];
  /** Draw ground under the tiles where nothing else does. */
  ground: boolean; onNotice: (message: string) => void;
};

/** Loads live OpenStreetMap tiles around the car, beyond the bundled cities. */
export function createTileStream(scene: THREE.Scene, { base, origin, covered, knownBuildings, ground, onNotice }: TileOptions) {
  const driving = createDrivingGraph(base, origin, covered, knownBuildings);
  const { graph } = driving, projection = localProjection(origin);
  const tiles = new Map<string, Tile>();
  let loading = 0, disposed = false, warned = false, current: Point = [0, 0];

  function roadGroup(edges: Edge[], rect: Rect) {
    const group = new THREE.Group();
    group.add(...createRoadMeshes(edges));
    if (ground) {
      const width = rect.maxX - rect.minX, depth = rect.maxZ - rect.minZ;
      // Subdivided so it can bend over hills.
      const land = new THREE.Mesh(new THREE.PlaneGeometry(width, depth, Math.ceil(width / 10), Math.ceil(depth / 10)),
        texturize(new THREE.MeshStandardMaterial({ color: "#afc3b0", roughness: .88 }), "yard"));
      land.rotation.x = -Math.PI / 2; land.position.set((rect.minX + rect.maxX) / 2, -.2, (rect.minZ + rect.maxZ) / 2);
      group.add(land);
    }
    return group;
  }
  function draw(tile: Tile) {
    const { edges, prepared } = tile.merged!;
    tile.group = roadGroup(edges, tile.rect);
    tile.buildings = createBuildings(tile.group, prepared);
    scene.add(tile.group);
  }
  function label(tile: Tile) {
    const { edges, prepared } = tile.merged!;
    const component = new Set(edges.flatMap(e => [e.a, e.b]));
    tile.labels = createStreetLabels({ ...graph, edges, component }, tile.group!, prepared.collides);
  }
  function hide(tile: Tile) {
    if (!tile.group) return;
    tile.labels?.dispose(); tile.buildings?.dispose(); scene.remove(tile.group);
    tile.group.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
      if (o instanceof THREE.InstancedMesh) o.dispose();
    });
    tile.group = tile.buildings = tile.labels = undefined;
  }
  function load(tile: Tile) {
    loading++; tile.retryAt = undefined;
    fetch(assetPath(`/api/tiles/${tile.x}/${tile.y}`), { signal: AbortSignal.timeout(150000) })
      .then(async response => {
        if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || `HTTP ${response.status}`);
        const data = await response.json() as OsmTile;
        if (!disposed) tile.merged = driving.merge(data);
      })
      .catch(error => {
        tile.retryAt = performance.now() + 30000;
        if (disposed || warned) return;
        warned = true; console.warn("Live map tile failed", error);
        onNotice("Live OpenStreetMap streets are unavailable right now. The downloaded map still works.");
      })
      .finally(() => { loading--; });
  }
  // Tiles wholly inside a bundled city have nothing to add.
  const bundled = (rect: Rect) => covered.some(c => inRect([rect.minX, rect.minZ], c) && inRect([rect.maxX, rect.maxZ], c));
  const near = (p: Point) => [...tiles.values()].filter(tile => tile.ready && tile.group && inRect(p, tile.rect, 120));
  const collides = (p: Point, y: number) => near(p).some(tile => tile.merged!.prepared.collides(p, y));

  return {
    graph,
    collides,
    contactNormal(p: Point, y: number, from: Point) {
      return near(p).find(tile => tile.merged!.prepared.collides(p, y))?.merged!.prepared.contactNormal(p, y, from) ?? null;
    },
    update(x: number, z: number) {
      current = [x, z];
      const [cx, cy] = projection.tile(x, z), wanted: Tile[] = [];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const id = `${cx + dx}/${cy + dy}`;
        const tile = tiles.get(id) ?? { x: cx + dx, y: cy + dy, rect: tileRect(cx + dx, cy + dy, origin), ready: false };
        if (rectGap(current, tile.rect) > LOAD_WITHIN || bundled(tile.rect)) continue;
        const fresh = !tiles.has(id);
        if (fresh) tiles.set(id, tile);
        if (fresh || (tile.retryAt && performance.now() > tile.retryAt)) wanted.push(tile);
      }
      wanted.sort((a, b) => rectGap(current, a.rect) - rectGap(current, b.rect)).forEach(tile => {
        if (loading < PARALLEL) load(tile);
        else tile.retryAt = performance.now();
      });
      let budget = 6;
      for (const tile of tiles.values()) {
        if (!tile.merged) continue;
        const gap = rectGap(current, tile.rect);
        if (gap > DRAW_WITHIN) { hide(tile); continue; }
        if (!tile.group) draw(tile);
        if (!tile.labels) {
          const started = performance.now();
          if (budget > 0 && tile.buildings!.build(budget)) {
            label(tile);
            if (!tile.ready) { tile.ready = true; driving.openTile(tile.x, tile.y); }
          }
          budget -= performance.now() - started;
          continue;
        }
        tile.labels.update(x, z);
      }
    },
    reveal(camera: THREE.Vector3, car: { x: number; y: number; z: number; heading: number }) {
      for (const tile of tiles.values()) if (tile.labels) tile.buildings!.reveal(camera, car, () => {});
    },
    dispose() { disposed = true; tiles.forEach(hide); }
  };
}
