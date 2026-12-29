import { randomUUID } from "node:crypto";
import { failure, HttpError, jsonBody, rateLimit, sameOrigin } from "@/lib/server/http";
import { fetchProvider, importSchema, importsEnabled } from "@/lib/server/provider";
import { getDb } from "@/lib/server/mongo";
import { prepareBuildings } from "@/lib/buildings";
import { buildGraph, CoverageError, generateChallenge } from "@/lib/graph";
export const runtime = "nodejs";
export const maxDuration = 40;
export async function POST(req: Request) {
  let release: (() => Promise<unknown>) | undefined;
  try {
    sameOrigin(req);
    if (!importsEnabled()) throw new HttpError(503, "City imports are not configured. Approved Mapsource credentials and MongoDB are required.");
    await rateLimit(req, "import", 2);
    const location = await jsonBody(req, importSchema), db = await getDb(), now = new Date();
    const budget = await db.collection("limits").findOneAndUpdate(
      { key: `import-day:${now.toISOString().slice(0, 10)}` },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + 172800000) } },
      { upsert: true, returnDocument: "after" }
    );
    const max = Math.min(50, Math.max(1, Number(process.env.CITY_IMPORT_DAILY_LIMIT) || 10));
    if (!budget || budget.count > max) throw new HttpError(429, "The server's daily city-import budget is exhausted. Bundled cities still work.");
    // Unique lease: only one billable import may execute on this deployment.
    const owner = randomUUID(), key = "city-import-lock";
    const lock = await db.collection("importLocks").updateOne(
      { key, $or: [{ expiresAt: { $lt: now } }, { owner: null }] },
      { $set: { owner, expiresAt: new Date(now.getTime() + 60000) } }
    );
    if (lock.modifiedCount !== 1) throw new HttpError(429, "Another city is importing. Try again in a minute.");
    release = () => db.collection("importLocks").updateOne({ key, owner }, { $set: { owner: null } });
    const snapshot = await fetchProvider(location), buildings = prepareBuildings(snapshot);
    try { generateChallenge(snapshot, buildGraph(snapshot, buildings.collides), 42); }
    catch (e) {
      if (e instanceof CoverageError) throw new HttpError(422, "This area has no usable connected alternate-route challenge. No snapshot was published.");
      throw e;
    }
    const json = JSON.stringify(snapshot);
    if (Buffer.byteLength(json) > 12000000) throw new HttpError(422, "Converted city exceeds the storage limit.");
    await db.collection("snapshots").updateOne({ version: snapshot.version },
      { $setOnInsert: { version: snapshot.version, city: snapshot.city, name: snapshot.name, json, createdAt: now } }, { upsert: true });
    return Response.json({ city: snapshot.city, version: snapshot.version, name: snapshot.name, verified: false }, { status: 201 });
  } catch (e) { return failure(e); }
  finally {
    if (release) try { await release(); } catch { console.error("[racer-import] Could not release import lease; it will expire."); }
  }
}
