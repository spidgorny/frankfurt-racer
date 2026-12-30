import * as THREE from "three";
import { Building } from "@/lib/buildings";
import { Edge, Graph, project } from "@/lib/graph";
import { World, inRect, rectGap } from "@/lib/region";
import { createBuildings } from "./buildingLayer";
import { createHighway } from "./highway";
import { createCityStream } from "./cityStream";
import { WaterPolygon } from "@/lib/water";
import { createStructures } from "./structures";
import { Car, targetNode } from "@/lib/driving";
import { Challenge, Point } from "@/lib/model";
import { createStreetLabels } from "./labels";
import { StreetObject, createProps } from "./props";
import { createSkyDome } from "./sky";
import { createDrape } from "./terrain";
import { createStations } from "./stations";
import { tramPlatforms } from "@/lib/trams";
import { createRoadMeshes, paving, roadMatrix } from "./roadMeshes";
import { createLighting, SUN_DIRECTION } from "./lighting";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { disposeSurfaces, texturize } from "./surfaces";
import { createTileStream } from "./tileStream";
import { createLife } from "./life";
import { Life } from "@/lib/traffic";
import { Lod2, withLod2 } from "@/lib/lod2";
import { streamElevation } from "@/lib/terrain";
import { Place, createFacades, createTramTracks, createTunnels, facadeSigns } from "./city";

export type CityDetails = { objects: StreetObject[]; places: Place[]; green: Point[][]; tram: Point[][]; parking: Point[][]; cycle: Point[][]; lod2?: Lod2 };
export const NO_DETAILS: CityDetails = { objects: [], places: [], green: [], tram: [], parking: [], cycle: [] };

const material = (color: string) => new THREE.MeshStandardMaterial({ color, roughness: .88 });
export function createScene(host: HTMLElement, graph: Graph, { buildings, cells, collides, posts: barriers }: { buildings: Building[]; cells: Map<string, Building[]>; collides: (p: Point, y: number) => boolean; posts: Point[] },
  challenge: Challenge, onError: (message: string) => void, details: CityDetails = NO_DETAILS, water: WaterPolygon[] = [],
  location?: { key: string; origin: Point; onElevation: (loaded: boolean) => void }) {
  let renderer: THREE.WebGLRenderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" }); }
  catch { throw new Error("WebGL is unavailable. Enable hardware acceleration or try a WebGL-capable browser."); }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, window.innerWidth < 700 ? 1.25 : 1.7));
  renderer.setClearColor("#c2dfe5"); renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.1;
  host.appendChild(renderer.domElement);
  renderer.domElement.setAttribute("aria-label", "Third-person 3D city driving view. Controls and route map are next to this view.");
  renderer.domElement.setAttribute("role", "img");
  const contextLost = (event: Event) => { event.preventDefault(); onError("Graphics context lost. Reload to restore the city; local scores are retained."); };
  renderer.domElement.addEventListener("webglcontextlost", contextLost);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog("#c2dfe5", 260, 1000);
  const camera = new THREE.PerspectiveCamera(54, 1, .2, 1600);
  const sky = createSkyDome(), reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  scene.add(sky.mesh);
  const lighting = createLighting(renderer, scene, window.innerWidth < 700);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), texturize(material("#afc3b0"), "yard"));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -7; scene.add(ground);
  const roads = graph.edges.filter(e => e.enabled && graph.component.has(e.a) && graph.component.has(e.b));
  const { minX, minZ, maxX, maxZ } = graph.bounds;
  const width = maxX - minX, depth = maxZ - minZ;
  sky.mesh.userData.flat = ground.userData.flat = true;
  const drape = createDrape(scene);
  let disposed = false;
  if (location) streamElevation(location.key, graph.bounds, location.origin, graph.inWater).then(grid => {
    if (disposed) return;
    drape.use(grid); location.onElevation(true);
  }).catch(() => { if (!disposed) location.onElevation(false); });
  // Cut trenches out of the free-roam ground so mapped underground roads stay visible.
  const mask = document.createElement("canvas"); mask.width = mask.height = 2048;
  const context = mask.getContext("2d");
  if (!context) throw new Error("Could not create the city ground surface.");
  context.fillStyle = "#fff"; context.fillRect(0, 0, 2048, 2048); context.strokeStyle = "#000"; context.lineCap = "round";
  for (const edge of roads) if (Math.min(edge.y, edge.y2) < -.1) {
    context.lineWidth = (edge.width + 1.6) / width * 2048;
    context.beginPath(); context.moveTo((edge.p[0] - minX) / width * 2048, (edge.p[1] - minZ) / depth * 2048);
    context.lineTo((edge.q[0] - minX) / width * 2048, (edge.q[1] - minZ) / depth * 2048); context.stroke();
  }
  for (const { outer, holes } of water) for (const [ring, color] of [[outer, "#000"], ...holes.map(h => [h, "#fff"])] as [Point[], string][]) {
    context.beginPath();
    for (const [x, z] of ring) context.lineTo((x - minX) / width * 2048, (z - minZ) / depth * 2048);
    context.fillStyle = color; context.fill();
  }
  const terrainTexture = new THREE.CanvasTexture(mask);
  // Parks are painted into the ground, so they can't flicker against it or cover trenches.
  const land = document.createElement("canvas"); land.width = land.height = 2048;
  const paint = land.getContext("2d")!;
  paint.fillStyle = "#afc3b0"; paint.fillRect(0, 0, 2048, 2048);
  for (const [rings, color] of [[details.green, "#729c5c"], [details.parking, "#8f9a9d"]] as const) {
    paint.fillStyle = color;
    for (const ring of rings) {
      paint.beginPath();
      for (const [x, z] of ring) paint.lineTo((x - minX) / width * 2048, (z - minZ) / depth * 2048);
      paint.fill();
    }
  }
  paint.strokeStyle = "#b4776a"; paint.lineWidth = Math.max(1.5, 2.2 / width * 2048);
  for (const line of details.cycle) {
    paint.beginPath();
    for (const [x, z] of line) paint.lineTo((x - minX) / width * 2048, (z - minZ) / depth * 2048);
    paint.stroke();
  }
  const landTexture = new THREE.CanvasTexture(land);
  landTexture.colorSpace = THREE.SRGBColorSpace; landTexture.anisotropy = 4;
  const terrainMaterial = texturize(material("#d6d2c4"), "land"); terrainMaterial.map = landTexture;
  terrainMaterial.alphaMap = terrainTexture; terrainMaterial.alphaTest = .5;
  // Subdivided so it can bend over hills.
  const terrain = new THREE.Mesh(new THREE.PlaneGeometry(width, depth, Math.ceil(width / 10), Math.ceil(depth / 10)), terrainMaterial);
  terrain.userData.ground = true;
  terrain.rotation.x = -Math.PI / 2; terrain.position.set((minX + maxX) / 2, -.1, (minZ + maxZ) / 2); scene.add(terrain);
  const corners = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]];
  const borderGeometry = new THREE.BufferGeometry().setFromPoints(corners.flatMap(([x, z], i) => {
    const [nextX, nextZ] = corners[(i + 1) % 4];
    return Array.from({ length: 200 }, (_, j) => new THREE.Vector3(x + (nextX - x) * j / 200, .12, z + (nextZ - z) * j / 200));
  }));
  const border = new THREE.LineLoop(borderGeometry, new THREE.LineBasicMaterial({ color: "#b86b31" }));
  scene.add(border);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const ribbon = new THREE.BoxGeometry(1, 1, 1, 1, 1, 16);
  scene.add(...createRoadMeshes(roads));
  const lanes = roads.flatMap(e => [...(e.bikeLeft ? [{ e, side: -1 }] : []), ...(e.bikeRight ? [{ e, side: 1 }] : [])]);
  const bikeLanes = new THREE.InstancedMesh(ribbon, texturize(paving(new THREE.Color("#a8655a")), "asphalt"), lanes.length);
  bikeLanes.userData.ground = true;
  lanes.forEach(({ e, side }, i) => {
    const offset = side * (e.width / 2 - .75), x = -(e.q[1] - e.p[1]) / e.length * offset, z = (e.q[0] - e.p[0]) / e.length * offset;
    const moved = { ...e, p: [e.p[0] + x, e.p[1] + z] as Point, q: [e.q[0] + x, e.q[1] + z] as Point };
    bikeLanes.setMatrixAt(i, roadMatrix(moved, 1.1, .03));
  });
  scene.add(bikeLanes);
  const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(.16, .18, .95, 8), material("#2f3b40"), barriers.length);
  barriers.forEach(([x, z], i) => posts.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, .5, z)));
  scene.add(posts);
  const structures = createStructures(scene, graph, roads, water);
  const dummy = new THREE.Object3D();
  const stripeEdges = roads.filter(e => e.width > 7 && e.length > 12);
  const stripes = new THREE.InstancedMesh(ribbon, material("#d2d7c9"), stripeEdges.length);
  stripeEdges.forEach((e, i) => {
    const matrix = roadMatrix(e, .16, .085);
    stripes.setMatrixAt(i, matrix);
  });
  scene.add(stripes);
  const oneWay = roads.filter(e => e.forward !== e.backward && e.length > 10);
  const arrowGeometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([
    0, .18, 1.6, -.65, .18, -.4, .65, .18, -.4
  ], 3));
  const arrows = new THREE.InstancedMesh(arrowGeometry,
    new THREE.MeshBasicMaterial({ color: "#e5e8d8", side: THREE.DoubleSide }), oneWay.length);
  oneWay.forEach((e, i) => {
    dummy.position.set((e.p[0] + e.q[0]) / 2, (e.y + e.y2) / 2, (e.p[1] + e.q[1]) / 2);
    dummy.scale.set(1, 1, 1);
    dummy.rotation.set(0, Math.atan2(e.q[0] - e.p[0], e.q[1] - e.p[1]) + (e.forward ? 0 : Math.PI), 0);
    dummy.updateMatrix(); arrows.setMatrixAt(i, dummy.matrix);
  });
  scene.add(arrows);
  const shapes = withLod2({ buildings, cells }, details.lod2);
  const town = createBuildings(scene, shapes);
  town.build();
  const car = new THREE.Group(), body = new THREE.Group(); car.add(body);
  car.rotation.order = "YXZ";
  const carBody = new THREE.MeshPhysicalMaterial({ color: "#e8481f", roughness: .38, metalness: .35, clearcoat: 1, clearcoatRoughness: .06 });
  const windowMat = new THREE.MeshStandardMaterial({ color: "#1d3947", roughness: .06, metalness: .85 });
  const addBox = (size: [number, number, number], pos: [number, number, number], mat: THREE.Material) => {
    const radius = Math.min(.14, Math.min(...size) * .45);
    const mesh = new THREE.Mesh(new RoundedBoxGeometry(...size, 3, radius), mat); mesh.position.set(...pos); body.add(mesh); return mesh;
  };
  addBox([1.85, .55, 4], [0, .7, 0], carBody);
  addBox([1.6, .5, 1.8], [0, 1.17, -.2], windowMat);
  addBox([1.7, .12, 1.2], [0, 1.47, -.35], carBody);
  addBox([.22, .02, 1.3], [-.3, .99, 1.25], material("#f5e8ce"));
  addBox([.22, .02, 1.3], [.3, .99, 1.25], material("#f5e8ce"));
  addBox([1.85, .12, .15], [0, .95, -2], windowMat);
  const tyre = material("#25343b"), hubMaterial = new THREE.MeshStandardMaterial({ color: "#d5dde0", roughness: .25, metalness: .9 });
  const wheels = [-.98, .98].flatMap(x => [-1.25, 1.25].map(z => {
    const pivot = new THREE.Group(), spin = new THREE.Group();
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(.39, .39, .25, 12), tyre);
    wheel.rotation.z = Math.PI / 2;
    spin.add(wheel, new THREE.Mesh(new THREE.BoxGeometry(.28, .55, .09), hubMaterial));
    pivot.position.set(x, .4, z); pivot.add(spin); car.add(pivot);
    return { pivot, spin, front: z > 0 };
  }));
  addBox([.45, .16, .04], [-.55, .8, 2.02], material("#fff4d0"));
  addBox([.45, .16, .04], [.55, .8, 2.02], material("#fff4d0"));
  const brakeLight = new THREE.MeshBasicMaterial({ color: "#6e1f1a" });
  addBox([.45, .16, .04], [-.55, .8, -2.02], brakeLight);
  addBox([.45, .16, .04], [.55, .8, -2.02], brakeLight);
  const reverseLight = addBox([.3, .14, .04], [0, .8, -2.02], new THREE.MeshBasicMaterial({ color: "#ffffff" }));
  reverseLight.visible = false;
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(2.5, 20), new THREE.MeshBasicMaterial({ color: "#22332e", transparent: true, opacity: .2, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2; shadow.scale.y = .65; scene.add(shadow, car);
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 70, 32, 1, true),
    new THREE.MeshBasicMaterial({ color: "#e7b338", transparent: true, opacity: .15, side: THREE.DoubleSide, depthWrite: false }));
  scene.add(beacon);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(9, .45, 6, 48), material("#e9ad25"));
  ring.rotation.x = Math.PI / 2; scene.add(ring);
  const start = graph.nodes.get(challenge.start)!;
  const startRing = new THREE.Mesh(new THREE.TorusGeometry(5, .25, 6, 32), material("#eff4d6"));
  startRing.rotation.x = Math.PI / 2; startRing.position.set(start[0], (graph.elevations.get(challenge.start) ?? 0) + .25, start[1]); scene.add(startRing);
  const skidPositions = new Float32Array(600 * 6), skidGeometry = new THREE.BufferGeometry();
  skidGeometry.setAttribute("position", new THREE.BufferAttribute(skidPositions, 3).setUsage(THREE.DynamicDrawUsage));
  skidGeometry.setDrawRange(0, 0);
  const skids = new THREE.LineSegments(skidGeometry, new THREE.LineBasicMaterial({ color: "#31443d", transparent: true, opacity: .45 }));
  skids.frustumCulled = false; scene.add(skids);
  let skidCount = 0, previousSkid: THREE.Vector3[] | null = null;
  const resize = new ResizeObserver(() => {
    const { width, height } = host.getBoundingClientRect();
    camera.aspect = width / Math.max(height, 1); camera.updateProjectionMatrix(); renderer.setSize(width, height);
  });
  resize.observe(host);
  let first = true, frames = 0, slow = 0, clock = 0;
  const look = new THREE.Vector3(), desired = new THREE.Vector3();
  const labels = createStreetLabels(graph, scene, collides);
  const carParks = details.parking.filter(ring => ring.length > 2).map((ring): StreetObject =>
    ["parking", ring.reduce((a, p) => a + p[0], 0) / ring.length, ring.reduce((a, p) => a + p[1], 0) / ring.length]);
  const props = createProps(graph, scene, [...details.objects, ...carParks]);
  const facades = createFacades(scene, facadeSigns(shapes.buildings, shapes.cells, details.places));
  const tunnels = createTunnels(scene, roads);
  createTramTracks(scene, graph, details.tram);
  const life = createLife(scene);
  let platforms: ReturnType<typeof createStations> | null = null;
  let driven = graph, highway: ReturnType<typeof createHighway> | null = null,
    cities: ReturnType<typeof createCityStream> | null = null, elevate = (x: number, z: number) => void [x, z];
  let tiles: ReturnType<typeof createTileStream> | null = null;
  return {
    /** Tram platforms arrive with the line data, after the scene is built. */
    tramStops(stops: ReturnType<typeof tramPlatforms>) {
      platforms?.dispose();
      platforms = createStations(scene, stops.map(({ x, y, z, heading, name }) => ({ x, y, z, name, angle: heading, platform: true })));
    },
    /** Streams live OpenStreetMap data beyond the bundled cities. The car then drives on the returned graph. */
    stream(options: Parameters<typeof createTileStream>[1]) {
      tiles = createTileStream(scene, options);
      driven = tiles.graph;
      scene.remove(border);
      return tiles;
    },
    /** Opens up the region around the city. Returns the collisions of the cities streamed in along the way. */
    connect(world: World, home: string, onCity: (name: string) => void) {
      const rect = world.rects.find(r => r.id === home)!;
      driven = world.graph;
      highway = createHighway(scene, world, rect);
      cities = createCityStream(scene, world, rect.id, location!.origin, onCity);
      scene.remove(border);
      // Out of town the elevation is streamed for a window that travels with the car.
      let current = location!.key;
      elevate = (x, z) => {
        const away = rectGap([x, z], rect) > 300;
        const ix = Math.round(x / 2000), iz = Math.round(z / 2000);
        const key = away ? `${location!.key}@${ix},${iz}` : location!.key;
        if (key === current) return;
        current = key;
        const bounds = away ? { minX: ix * 2000 - 3000, maxX: ix * 2000 + 3000, minZ: iz * 2000 - 3000, maxZ: iz * 2000 + 3000 } : graph.bounds;
        streamElevation(key, bounds, location!.origin, world.graph.inWater)
          .then(grid => { if (!disposed && current === key) drape.use(grid); }).catch(() => { /* keep the last terrain */ });
      };
      return cities;
    },
    draw(state: Car, frameMs: number, quality: "auto" | "low" | "high", streets: Life) {
      car.position.set(state.x, state.y + .08, state.z); car.rotation.y = state.heading;
      const road = driven.edges[state.edge], found = project([state.x, state.z], road);
      // Tilt with the ramp the car is actually on.
      const slope = Math.abs(found.y - state.y) < .5 && found.distance < road.width / 2 + .5
        ? (road.y2 - road.y) / road.length * Math.cos(state.heading - Math.atan2(road.q[0] - road.p[0], road.q[1] - road.p[1])) : 0;
      const elapsed = Math.min(frameMs, 100) / 1000, settle = 1 - Math.exp(-elapsed * 9);
      car.rotation.x += (-Math.atan(slope) - car.rotation.x) * settle;
      // Body leans out of corners and dips under braking.
      body.rotation.x += (-state.ax * .006 - body.rotation.x) * settle;
      body.rotation.z += (state.ay * .009 - body.rotation.z) * settle;
      for (const wheel of wheels) {
        if (wheel.front) wheel.pivot.rotation.y = state.steer;
        wheel.spin.rotation.x = (wheel.spin.rotation.x + state.speed * elapsed / .39) % (Math.PI * 2);
      }
      brakeLight.color.set(state.brakePedal > .1 ? "#ff3b2f" : "#6e1f1a");
      reverseLight.visible = state.gear === "R";
      if (!reducedMotion.matches) clock += elapsed * 1000;
      const target = targetNode(state, challenge), goal = graph.nodes.get(target)!, goalY = graph.elevations.get(target) ?? 0;
      beacon.position.set(goal[0], goalY + 35, goal[1]);
      ring.position.set(goal[0], goalY + .5 + Math.abs(Math.sin(clock / 260)) * 3, goal[1]);
      ring.scale.setScalar(1 + Math.sin(clock / 130) * .1);
      props.update(clock, state.x, state.z);
      platforms?.update(state.x, state.z);
      structures.update(clock);
      life.update(streets, clock / 1000, state.x, state.z);
      if (state.drifting) {
        const wheels = [-.75, .75].map(offset => new THREE.Vector3(
          state.x + Math.cos(state.heading) * offset - Math.sin(state.heading) * 1.2, state.y + .14,
          state.z - Math.sin(state.heading) * offset - Math.cos(state.heading) * 1.2));
        const gap = previousSkid ? wheels[0].distanceTo(previousSkid[0]) : Infinity;
        if (previousSkid && gap > .3 && gap < 8) {
          wheels.forEach((wheel, i) => {
            const index = (skidCount++ % 600) * 6;
            previousSkid![i].toArray(skidPositions, index); wheel.toArray(skidPositions, index + 3);
          });
          skidGeometry.getAttribute("position").needsUpdate = true;
          skidGeometry.setDrawRange(0, Math.min(600, skidCount) * 2);
        }
        if (gap > .3) previousSkid = wheels;
      } else previousSkid = null;
      shadow.position.set(state.x, state.y + .12, state.z);
      const ready = state.phase === "ready";
      const back = ready ? 72 : 17 + Math.abs(state.speed) * .28;
      desired.set(state.x - Math.sin(state.heading) * back, state.y + (ready ? 64 : 11 + Math.abs(state.speed) * .1),
        state.z - Math.cos(state.heading) * back);
      if (first) { camera.position.copy(desired); first = false; }
      camera.position.lerp(desired, 1 - Math.exp(-Math.min(frameMs, 100) / 180));
      look.set(state.x + Math.sin(state.heading) * 12, state.y + 1.2, state.z + Math.cos(state.heading) * 12);
      camera.lookAt(look);
      sky.update(camera, frameMs, !reducedMotion.matches && !document.hidden);
      labels.update(state.x, state.z);
      facades.update(state.x, state.z);
      tunnels.update(state.x, state.y, state.z);
      if (frames % 4 === 0) {
        town.reveal(camera.position, state, (id, value) => facades.setHidden(id, value));
        cities?.reveal(camera.position, state);
        tiles?.reveal(camera.position, state);
      }
      tiles?.update(state.x, state.z);
      if (highway) {
        highway.update(state.x, state.z); cities!.update(state.x, state.z, clock);
        ground.position.x = state.x; ground.position.z = state.z;
        elevate(state.x, state.z);
      }
      frames++; if (frameMs > 30) slow++;
      if (frames % 180 === 0 || frames === 1) {
        const ratio = quality === "low" ? 1 : quality === "high" ? Math.min(devicePixelRatio, 2) :
          Math.min(devicePixelRatio, slow > 45 ? 1 : window.innerWidth < 700 ? 1.25 : 1.7);
        if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
        slow = 0;
      }
      drape.update(state.x, state.z, ground, -7);
      lighting.update(state.x + Math.sin(state.heading) * 45, state.y, state.z + Math.cos(state.heading) * 45,
        quality !== "low" && (quality === "high" || renderer.getPixelRatio() > 1 || devicePixelRatio <= 1));
      beacon.rotation.y += .002; renderer.render(scene, camera);
    },
    dispose() {
      resize.disconnect(); renderer.domElement.removeEventListener("webglcontextlost", contextLost);
      highway?.dispose(); cities?.dispose(); tiles?.dispose();
      labels.dispose(); life.dispose(); props.dispose(); platforms?.dispose(); facades.dispose(); tunnels.dispose(); structures.dispose(); landTexture.dispose(); disposeSurfaces(); lighting.dispose();
      const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
      scene.traverse(o => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
          geometries.add(o.geometry);
          (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => materials.add(m));
          if (o instanceof THREE.InstancedMesh) o.dispose();
        }
      });
      terrainTexture.dispose(); town.dispose(); disposed = true; drape.dispose();
      geometries.forEach(g => g.dispose()); materials.forEach(m => m.dispose()); renderer.dispose(); renderer.domElement.remove();
    }
  };
}
