import { prepareBuildings } from "@/lib/buildings";
import { Snapshot } from "@/lib/model";
import { assetPath } from "@/lib/runtime";
import { Highways, buildWorld, packWorld } from "@/lib/region";

self.onmessage = async ({ data: home }: MessageEvent<Snapshot>) => {
  try {
    const response = await fetch(assetPath("/data/highways.json"));
    if (!response.ok) throw new Error(`Regional roads: HTTP ${response.status}`);
    const world = buildWorld(home, await response.json() as Highways, prepareBuildings(home).collides);
    self.postMessage({ world: world && packWorld(world) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
