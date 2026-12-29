import { failure, HttpError, rateLimit } from "@/lib/server/http";
import { getDb } from "@/lib/server/mongo";
import { resolveChallenge } from "@/lib/server/challenges";
export const runtime = "nodejs";
export async function GET(req: Request) {
  try {
    await rateLimit(req, "board", 60);
    const id = new URL(req.url).searchParams.get("challenge");
    if (!id || id.length > 140) throw new HttpError(400, "A challenge ID is required.");
    await resolveChallenge(id);
    const db = await getDb();
    const scores = await db.collection("runs").find({ challengeId: id, status: "finished" }, {
      projection: { _id: 0, nickname: 1, durationMs: 1, finishedAt: 1, verified: 1 }
    }).sort({ durationMs: 1, finishedAt: 1 }).limit(20).toArray();
    return Response.json({ scores, verified: false }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) { return failure(e); }
}
