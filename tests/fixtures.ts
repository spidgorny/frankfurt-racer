import type { Snapshot } from "../src/lib/model";
export function grid(): Snapshot {
  const nodes: Snapshot["nodes"] = {}, roads: Snapshot["roads"] = [];
  for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) nodes[`${x}-${z}`] = [x * 200, z * 200];
  for (let i = 0; i < 5; i++) {
    roads.push({ id: `row${i}`, nodes: [0, 1, 2, 3, 4].map(x => `${x}-${i}`), tags: { highway: "residential", name: `Street ${i}`, width: "9" } });
    roads.push({ id: `col${i}`, nodes: [0, 1, 2, 3, 4].map(z => `${i}-${z}`), tags: { highway: "residential", width: "9" } });
  }
  return {
    schema: 1, city: "frankfurt", name: "Test Frankfurt", version: "frankfurt-v1-aaaaaaaaaaaa",
    origin: [8.681, 50.111], bbox: [8.66, 50.1, 8.7, 50.12],
    provenance: { provider: "Test", source: "https://download.geofabrik.de/", sha256: "a".repeat(64),
      timestamp: "test", importer: "test", license: "ODbL-1.0", attribution: "© OpenStreetMap contributors" },
    nodes, roads, buildings: []
  };
}
