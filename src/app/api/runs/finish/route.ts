import { HttpError, failure, jsonBody, rateLimit, sameOrigin } from "@/lib/server/http";
import { getDb } from "@/lib/server/mongo";
import { finishSchema, tokenHash, validateFinish } from "@/lib/server/scores";
import { RULES } from "@/lib/model";
export const runtime = "nodejs";
export async function POST(req: Request) {
  try {
    sameOrigin(req); await rateLimit(req, "finish", 20);
    const input = await jsonBody(req, finishSchema), db = await getDb();
    const query = { tokenHash: tokenHash(input.token), status: "started" };
    const run = await db.collection("runs").findOne(query), now = new Date();
    if (!run) throw new HttpError(409, "Run is missing, expired, or already finished.");
    if (run.rules !== RULES || !Number.isFinite(run.minimumDistance))
      throw new HttpError(409, "This run uses older driving rules. Start a new challenge.");
    validateFinish({ minimumDistance: run.minimumDistance }, input, run.startedAt, now);
    const result = await db.collection("runs").updateOne({ ...query, expiresAt: { $gt: now } }, {
      $set: { status: "finished", finishedAt: now, durationMs: input.durationMs,
        distance: input.distance, recoveries: input.recoveries, verified: false },
      $unset: { expiresAt: "" }
    });
    if (result.modifiedCount !== 1) throw new HttpError(409, "Run expired or was already submitted.");
    return Response.json({ submitted: true, verified: false }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) { return failure(e); }
}
