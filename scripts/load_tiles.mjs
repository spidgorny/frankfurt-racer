// Copies the importer's tile files into MongoDB: npm run tiles:load
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { MongoClient } from "mongodb";

const root = process.env.MAP_TILE_DIR || path.join(process.cwd(), ".local", "tiles");
if (!process.env.MONGODB_URI) throw new Error("Set MONGODB_URI (for example in .env.local).");
const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const tiles = client.db(process.env.MONGODB_DATABASE || "frankfurt_racer").collection("tiles");
let batch = [], total = 0;
const flush = async () => {
  if (batch.length) await tiles.bulkWrite(batch, { ordered: false });
  total += batch.length; batch = [];
};
for (const x of await readdir(root)) for (const name of await readdir(path.join(root, x))) {
  if (!name.endsWith(".json")) continue;
  const tile = JSON.parse(await readFile(path.join(root, x, name), "utf8"));
  const id = `${tile.x}/${tile.y}`;
  batch.push({ replaceOne: { filter: { _id: id }, replacement: tile, upsert: true } });
  if (batch.length >= 50) await flush();
}
await flush();
await client.close();
console.log(`${total} tiles stored in MongoDB.`);
