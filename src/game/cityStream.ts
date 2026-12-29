import * as THREE from "three";
import { prepareBuildings } from "@/lib/buildings";
import { buildGraph } from "@/lib/graph";
import { fetchLod2, moveLod2, withLod2 } from "@/lib/lod2";
import { Point, snapshotSchema } from "@/lib/model";
import { Rect, World, inRect, reframe, reframeSnapshot, rectGap } from "@/lib/region";
import type { CityDetails } from "./scene";
import { createBuildings, polygonShape } from "./buildingLayer";
import { createFacades, createTramTracks, facadeSigns } from "./city";
import { createStreetLabels } from "./labels";
import { StreetObject, createProps } from "./props";
import { placeTrams, tramObstacles } from "@/lib/trams";
import { createTrams } from "./tramModel";

const LOAD_WITHIN = 1500, DROP_BEYOND = 2800;

async function fetchCity(id: string, origin: Point) {
  const response = await fetch(`/data/${id}.json`);
  if (!response.ok) throw new Error(`No snapshot for ${id}.`);
  const source = snapshotSchema.parse(await response.json());
  const data = reframeSnapshot(source, origin), move = reframe(source.origin, origin);
  const props = await fetch(`/data/${id}-props.json`).then(r => r.ok ? r.json() : null).catch(() => null) as
    (CityDetails & { version: string }) | null;
  const ring = (points: Point[]) => points.map(move);
  const details: CityDetails | null = props?.version === data.version ? {
    objects: props.objects.map(o => [o[0], ...move([o[1], o[2]]), ...o.slice(3)] as unknown as StreetObject),
    places: props.places.map(p => [p[0], ...move([p[1], p[2]]), ...p.slice(3)] as CityDetails["places"][number]),
    green: props.green.map(ring), tram: props.tram.map(ring), parking: (props.parking ?? []).map(ring), cycle: []
  } : null;
  const buildings = prepareBuildings(data);
  const shapes = withLod2(buildings, moveLod2(await fetchLod2(id, data.version), move));
  return { data, details, buildings, shapes, graph: buildGraph(data, buildings.collides) };
}

type Layer = {
  rect: Rect; group: THREE.Group; prepared?: Awaited<ReturnType<typeof fetchCity>>;
  buildings?: ReturnType<typeof createBuildings>; ready: boolean;
  labels?: ReturnType<typeof createStreetLabels>; props?: ReturnType<typeof createProps>;
  facades?: ReturnType<typeof createFacades>; trams?: ReturnType<typeof createTrams>;
  obstacles?: ReturnType<typeof tramObstacles>;
};

/** Streams the other cities of the region in as the car approaches them. */
export function createCityStream(scene: THREE.Scene, world: World, home: string, origin: Point, onCity: (name: string) => void) {
  const layers = new Map<string, Layer>();
  const failed = new Set<string>();
  let disposed = false;
  const drop = (id: string) => {
    const layer = layers.get(id);
    if (!layer) return;
    layers.delete(id); world.open.delete(id);
    layer.labels?.dispose(); layer.props?.dispose(); layer.facades?.dispose(); layer.buildings?.dispose(); layer.trams?.dispose();
    scene.remove(layer.group);
    layer.group.traverse(o => {
      if (!(o instanceof THREE.Mesh || o instanceof THREE.Line)) return;
      o.geometry.dispose();
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose();
      if (o instanceof THREE.InstancedMesh) o.dispose();
    });
  };
  const load = (rect: Rect) => {
    const layer: Layer = { rect, group: new THREE.Group(), ready: false };
    layers.set(rect.id, layer);
    fetchCity(rect.id, origin).then(prepared => {
      if (disposed || layers.get(rect.id) !== layer) return;
      layer.prepared = prepared;
      layer.buildings = createBuildings(layer.group, prepared.shapes);
      scene.add(layer.group);
    }).catch(() => { failed.add(rect.id); layers.delete(rect.id); });
  };
  const finish = (layer: Layer) => {
    const { graph, buildings, details } = layer.prepared!;
    layer.labels = createStreetLabels(graph, layer.group, buildings.collides);
    if (details) {
      const carParks = details.parking.filter(ring => ring.length > 2).map((ring): StreetObject =>
        ["parking", ring.reduce((a, p) => a + p[0], 0) / ring.length, ring.reduce((a, p) => a + p[1], 0) / ring.length]);
      layer.props = createProps(graph, layer.group, [...details.objects, ...carParks]);
      layer.facades = createFacades(layer.group, facadeSigns(layer.prepared!.shapes.buildings, layer.prepared!.shapes.cells, details.places));
      createTramTracks(layer.group, graph, details.tram);
      layer.obstacles = tramObstacles(placeTrams(details.tram, graph, buildings.collides));
      layer.trams = createTrams(layer.group, layer.obstacles.trams);
      const park = new THREE.MeshStandardMaterial({ color: "#86ab78", roughness: .9 });
      for (const ring of details.green) if (ring.length > 2) {
        const mesh = new THREE.Mesh(new THREE.ShapeGeometry(polygonShape(ring, [])), park);
        mesh.rotation.x = -Math.PI / 2; mesh.position.y = -.12; layer.group.add(mesh);
      }
    }
    layer.ready = true; world.open.add(layer.rect.id);
    onCity(layer.prepared!.data.name);
  };
  const near = (p: Point) => [...layers.values()].filter(layer => layer.ready && inRect(p, layer.rect, 60));
  const hit = (p: Point, y: number) => near(p).find(layer =>
    layer.prepared!.buildings.collides(p, y) || layer.obstacles?.collides(p, y));
  return {
    collides: (p: Point, y: number) => !!hit(p, y),
    contactNormal(p: Point, y: number, from: Point) {
      const layer = hit(p, y);
      if (!layer) return null;
      const { buildings } = layer.prepared!;
      return buildings.collides(p, y) ? buildings.contactNormal(p, y, from) : layer.obstacles!.contactNormal(p, y, from);
    },
    update(x: number, z: number, clock: number) {
      for (const rect of world.rects) {
        if (rect.id === home || failed.has(rect.id)) continue;
        const gap = rectGap([x, z], rect);
        if (gap < LOAD_WITHIN && !layers.has(rect.id)) load(rect);
        else if (gap > DROP_BEYOND) drop(rect.id);
      }
      for (const layer of layers.values()) {
        if (!layer.buildings) continue;
        if (!layer.ready) { if (layer.buildings.build(6)) finish(layer); continue; }
        layer.labels!.update(x, z); layer.props?.update(clock, x, z); layer.facades?.update(x, z);
      }
    },
    reveal(camera: THREE.Vector3, car: { x: number; y: number; z: number; heading: number }) {
      for (const layer of layers.values()) if (layer.ready)
        layer.buildings!.reveal(camera, car, (id, value) => layer.facades?.setHidden(id, value));
    },
    dispose() { disposed = true; [...layers.keys()].forEach(drop); }
  };
}
