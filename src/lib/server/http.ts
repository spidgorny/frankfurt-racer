import { z } from "zod";
import { getDb } from "./mongo";

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export async function jsonBody<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  if (!req.headers.get("content-type")?.startsWith("application/json")) throw new HttpError(415, "Send application/json.");
  const reader = req.body?.getReader();
  if (!reader) throw new HttpError(400, "A JSON body is required.");
  let bytes = 0, text = "";
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 4096) { await reader.cancel(); throw new HttpError(413, "Request exceeds 4 KB."); }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new HttpError(400, "Invalid JSON."); }
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, "Invalid request fields.");
  return result.data;
}
const buckets = new Map<string, { count: number; reset: number }>();
export async function rateLimit(req: Request, action: string, limit: number, now = Date.now()) {
  const ip = process.env.TRUST_PROXY === "1"
    ? (req.headers.get("x-forwarded-for")?.split(",")[0].trim().slice(0, 100) || "unknown")
    : "single-host";
  const key = `${action}:${ip}:${Math.floor(now / 60000)}`;
  if (process.env.MONGODB_URI) {
    const db = await getDb();
    const bucket = await db.collection("limits").findOneAndUpdate(
      { key }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(now + 120000) } },
      { upsert: true, returnDocument: "after" }
    );
    if ((bucket?.count ?? limit + 1) > limit) throw new HttpError(429, "Too many requests. Try again in a minute.");
    return;
  }
  for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
  const bucket = buckets.get(key) ?? { count: 0, reset: now + 60000 };
  bucket.count++; buckets.set(key, bucket);
  if (bucket.count > limit) throw new HttpError(429, "Too many requests. Try again in a minute.");
}
export function sameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  const publicOrigin = process.env.APP_ORIGIN || process.env.PORTLESS_URL || new URL(req.url).origin;
  if (origin && origin !== new URL(publicOrigin).origin) throw new HttpError(403, "Cross-origin writes are not allowed.");
}
export function failure(error: unknown) {
  if (error instanceof HttpError) return Response.json({ error: error.message }, {
    status: error.status, headers: { "Cache-Control": "no-store", ...(error.status === 429 ? { "Retry-After": "60" } : {}) }
  });
  console.error("[racer-api] Request failed", error instanceof Error ? error.name : "UnknownError");
  return Response.json({ error: "Service unavailable. Your local game and scores still work." }, { status: 503 });
}
