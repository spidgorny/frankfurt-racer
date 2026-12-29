import { prepareBuildings } from "./buildings";
import { Graph, blocked, gradedElevations, indexEdge, linkEdge, markWaterBridges, roadEdges } from "./graph";
import { Point, Snapshot } from "./model";
import { Rect, inRect } from "./region";
import { OsmTile, tileAt, tileBounds } from "./tiles";

const scale = (latitude: number) => 111320 * Math.cos(latitude * Math.PI / 180);
export function localProjection(origin: Point) {
  const east = scale(origin[1]);
  return {
    local: ([lon, lat]: Point): Point => [(lon - origin[0]) * east, -(lat - origin[1]) * 111320],
    tile: (x: number, z: number) => tileAt(origin[0] + x / east, origin[1] - z / 111320)
  };
}
export function tileRect(x: number, y: number, origin: Point): Rect {
  const [west, south, east, north] = tileBounds(x, y), { local } = localProjection(origin);
  const [minX, maxZ] = local([west, south]), [maxX, minZ] = local([east, north]);
  return { id: `${x}/${y}`, minX, maxX, minZ, maxZ };
}

const key = (a: string, b: string) => a < b ? `${a}|${b}` : `${b}|${a}`;

/**
 * A private copy of the driving graph that live tiles can grow. The original stays
 * untouched, so routes and races are the same for every player.
 */
export function createDrivingGraph(base: Graph, origin: Point, covered: Rect[], knownBuildings: Iterable<string> = []) {
  const graph: Graph = {
    ...base, nodes: new Map(base.nodes), edges: base.edges.slice(),
    adj: new Map([...base.adj].map(([id, links]) => [id, links.slice()])),
    component: new Set(base.component), elevations: new Map(base.elevations),
    cells: new Map([...base.cells].map(([id, edges]) => [id, edges.slice()])),
    bounds: { ...base.bounds }
  };
  const open = new Set<string>(), projection = localProjection(origin);
  const segments = new Set(base.edges.map(e => key(e.a, e.b))), buildingIds = new Set(knownBuildings);
  const bundled = (p: Point) => covered.some(r => inRect(p, r));
  // Outside the bundled cities the car may leave the road only on loaded tiles.
  const before = base.open ?? bundled;
  graph.open = p => before(p) || open.has(projection.tile(...p).join("/"));

  return {
    graph,
    /** Adds what the bundled data lacks. Returns the new roads and buildings in local metres. */
    merge(tile: OsmTile) {
      const nodes = new Map<string, Point>();
      for (const [id, lonLat] of Object.entries(tile.nodes)) nodes.set(id, graph.nodes.get(id) ?? projection.local(lonLat));
      // Underground roads would disappear below the streamed ground, so they are drawn at street level.
      const roads = tile.roads.map(road => {
        const tags = { ...road.tags };
        if (!tags.name && tags.ref) tags.name = tags.ref;
        if (tags.tunnel || Number(tags.layer) < 0) { delete tags.tunnel; delete tags.layer; }
        return { ...road, tags };
      });
      const edges = roadEdges(nodes, roads).filter(e => {
        if (segments.has(key(e.a, e.b)) || (bundled(e.p) && bundled(e.q))) return false;
        segments.add(key(e.a, e.b)); return true;
      });
      markWaterBridges(edges, graph.inWater);
      const elevations = gradedElevations(nodes, edges);
      const move = (ring: Point[]) => ring.map(projection.local);
      const buildings: Snapshot["buildings"] = [];
      for (const b of tile.buildings) {
        if (buildingIds.has(b.id)) continue;
        const polygons = b.polygons.map(p => ({ outer: move(p.outer), holes: p.holes.map(move) }));
        if (bundled(polygons[0].outer[0])) continue;
        buildingIds.add(b.id); buildings.push({ ...b, polygons });
      }
      const prepared = prepareBuildings({ roads: [], nodes: {}, buildings } as unknown as Snapshot);
      for (const edge of edges) {
        for (const id of [edge.a, edge.b]) {
          if (!graph.nodes.has(id)) graph.nodes.set(id, nodes.get(id)!);
          // Shared nodes keep their height, so tiles join without steps.
          if (!graph.elevations.has(id)) graph.elevations.set(id, elevations.get(id) ?? 0);
        }
        edge.y = graph.elevations.get(edge.a)!; edge.y2 = graph.elevations.get(edge.b)!;
        edge.id = graph.edges.length; graph.edges.push(edge);
        if (blocked(edge, prepared.collides)) { edge.enabled = false; continue; }
        linkEdge(graph.adj, edge); indexEdge(graph.cells, edge);
        graph.component.add(edge.a); graph.component.add(edge.b);
      }
      return { edges, prepared };
    },
    /** Lets the car roam a tile once its roads and buildings are in place. */
    openTile(x: number, y: number) {
      open.add(`${x}/${y}`);
      const rect = tileRect(x, y, origin), b = graph.bounds;
      graph.bounds = { minX: Math.min(b.minX, rect.minX), maxX: Math.max(b.maxX, rect.maxX),
        minZ: Math.min(b.minZ, rect.minZ), maxZ: Math.max(b.maxZ, rect.maxZ) };
    }
  };
}
