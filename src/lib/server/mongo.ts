import { MongoClient } from "mongodb";
import { HttpError } from "./http";
let connection: Promise<MongoClient> | undefined;
export async function getDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new HttpError(503, "Online leaderboard is not configured. Scores stay on this device.");
  if (!connection) connection = (async () => {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000, maxPoolSize: 8 });
    await client.connect();
    const db = client.db(process.env.MONGODB_DATABASE || "frankfurt_racer");
    await Promise.all([
      db.collection("runs").createIndex({ tokenHash: 1 }, { unique: true }),
      db.collection("runs").createIndex({ challengeId: 1, status: 1, durationMs: 1, finishedAt: 1 }),
      db.collection("runs").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      db.collection("limits").createIndex({ key: 1 }, { unique: true }),
      db.collection("limits").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      db.collection("snapshots").createIndex({ version: 1 }, { unique: true }),
      db.collection("importLocks").createIndex({ key: 1 }, { unique: true })
    ]);
    await db.collection("importLocks").updateOne({ key: "city-import-lock" }, { $setOnInsert: { owner: null } }, { upsert: true });
    return client;
  })().catch(error => { connection = undefined; throw error; });
  return (await connection).db(process.env.MONGODB_DATABASE || "frankfurt_racer");
}
