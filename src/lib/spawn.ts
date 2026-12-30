import { prepareBuildings } from "./buildings";
import { CoverageError, MIN_PICKED_GAP, buildGraph, customChallenge, distance, nearestNode } from "./graph";
import { Point, Snapshot } from "./model";

/** Village spawns use their nearest connected streets, not a random big-city junction. */
export function prepareSpawn(data: Snapshot, point: Point) {
  const buildings = prepareBuildings(data);
  let graph = buildGraph(data, buildings.collides);
  const start = nearestNode({ ...graph, component: new Set(graph.nodes.keys()) }, point, 1000);
  if (!start) throw new CoverageError("No accessible driving street was found within 1 km. Pick closer to a village road.");
  if (!graph.component.has(start)) graph = buildGraph(data, buildings.collides, start);
  let end: string | null = null, best = Infinity;
  for (const id of [...graph.component].sort()) {
    const gap = distance(graph.nodes.get(start)!, graph.nodes.get(id)!);
    if (gap >= MIN_PICKED_GAP && Math.abs(gap - 600) < best) { best = Math.abs(gap - 600); end = id; }
  }
  if (!end) throw new CoverageError("Not enough connected driving streets here for a route. Pick another nearby road.");
  return { buildings, graph, challenge: customChallenge(data, graph, start, end) };
}
