import { snapshotSchema } from "../model";
import { HttpError } from "./http";
import { getDb } from "./mongo";
export async function storedSnapshot(version: string) {
  if (!/^city-[a-f0-9]{12}-v1-[a-f0-9]{12}$/.test(version)) throw new HttpError(400, "Invalid imported snapshot version.");
  const doc = await (await getDb()).collection("snapshots").findOne({ version });
  if (!doc) throw new HttpError(404, "This pinned city snapshot is not available on this server.");
  return snapshotSchema.parse(JSON.parse(doc.json));
}
