import { Point, Snapshot } from "@/lib/model";
import { assetPath } from "@/lib/runtime";
import { Highways, PackedWorld, World, buildWorld, packWorld, unpackWorld } from "@/lib/region";

type Collides = (p: Point, y: number) => boolean;

const built = new Map<string, Promise<PackedWorld | null>>();

function inWorker(home: Snapshot) {
  return new Promise<PackedWorld | null>((resolve, reject) => {
    const worker = new Worker(new URL("./region.worker.ts", import.meta.url), { type: "module" });
    const settle = (done: () => void) => { worker.terminate(); done(); };
    worker.onmessage = ({ data }: MessageEvent<{ world?: PackedWorld | null; error?: string }>) =>
      settle(() => data.error ? reject(new Error(data.error)) : resolve(data.world ?? null));
    worker.onerror = event => settle(() => reject(new Error(event.message || "The region worker did not start.")));
    worker.postMessage(home);
  });
}

// Offline before the worker script was cached: the page's own code can still do it, with a short stall.
async function onMainThread(home: Snapshot, collides: Collides) {
  const response = await fetch(assetPath("/data/highways.json"));
  if (!response.ok) throw new Error(`Regional roads: HTTP ${response.status}`);
  const world = buildWorld(home, await response.json() as Highways, collides);
  return world && packWorld(world);
}

/** The region around a bundled city, prepared once per snapshot without stalling the drive. */
export async function loadRegion(home: Snapshot, collides: Collides): Promise<World | null> {
  let packed = built.get(home.version);
  if (!packed) {
    packed = inWorker(home).catch(error => {
      console.warn("Preparing the region on the main thread", error);
      return onMainThread(home, collides);
    });
    built.set(home.version, packed);
    packed.catch(() => built.delete(home.version));
  }
  const world = await packed;
  return world && unpackWorld(world, home);
}
