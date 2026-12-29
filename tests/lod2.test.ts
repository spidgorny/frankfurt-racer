import { describe, expect, it } from "vitest";
import { Corner, faces, wallsUnder, withLod2 } from "@/lib/lod2";
import { cellKey } from "@/lib/graph";

// A gable roof over a 10 x 8 m house: two slopes sharing the ridge, wound the same way.
const gable: Corner[][] = [
  [[0, 0, 6], [10, 0, 6], [10, 4, 9], [0, 4, 9]],
  [[0, 4, 9], [10, 4, 9], [10, 8, 6], [0, 8, 6]]
];

describe("LoD2 buildings", () => {
  it("adds no wall under a shared ridge and joins the gable ends into one face", () => {
    const walls = wallsUnder(gable);
    expect(walls).toHaveLength(6);
    const end = faces(walls).filter(w => w.a[0] === 10 && w.b[0] === 10);
    expect(end.map(w => [w.u, w.length, w.top])).toEqual([[0, 8, 6], [4, 8, 6]]);
  });

  it("walls only the step between roofs of different heights", () => {
    const walls = wallsUnder([
      [[0, 0, 10], [5, 0, 10], [5, 5, 10], [0, 5, 10]],
      [[5, 0, 4], [9, 0, 4], [9, 5, 4], [5, 5, 4]]
    ]);
    const step = walls.filter(w => w.a[0] === 5 && w.b[0] === 5);
    expect(step).toHaveLength(1);
    expect([step[0].baseA, step[0].a[2]]).toEqual([4, 10]);
  });

  it("reshapes only matched buildings and files roof overhangs for occlusion", () => {
    const building = (id: string) => ({ id, tags: {}, minHeight: 0, height: 9,
      polygons: [{ outer: [[0, 0], [9, 0], [9, 9], [0, 0]] as [number, number][], holes: [] }] });
    const list = [building("a"), building("b")];
    const cells = new Map([[cellKey(0, 0), list]]);
    const result = withLod2({ buildings: list, cells }, { a: [[0, 0, 80, 300, 0, 80, 300, 90, 120]] });
    expect(result.buildings[0]).toMatchObject({ height: 12, roofs: [[[0, 0, 8], [30, 0, 8], [30, 9, 12]]] });
    expect(result.buildings[1]).toBe(list[1]);
    expect(result.cells.get(cellKey(30, 9))).toContain(result.buildings[0]);
    expect(list[0].height).toBe(9);
  });
});
