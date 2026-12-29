import { failure, jsonBody, rateLimit, sameOrigin } from "@/lib/server/http";
import { getDb } from "@/lib/server/mongo";
import { resolveChallenge } from "@/lib/server/challenges";
import { runToken, startSchema, tokenHash } from "@/lib/server/scores";
export const runtime = "nodejs";
export async function POST(req: Request) {
  try {
    sameOrigin(req); await rateLimit(req, "start", 12);
    const body = await jsonBody(req, startSchema);
    const challenge = await resolveChallenge(body.challengeId), db = await getDb();
    const token = runToken(), now = new Date();
    await db.collection("runs").insertOne({
      tokenHash: tokenHash(token), challengeId: challenge.id, nickname: body.nickname,
      startedAt: now, status: "started", minimumDistance: challenge.minimumDistance, rules: challenge.rules,
      expiresAt: new Date(now.getTime() + 7200000), verified: false
    });
    return Response.json({ token, startedAt: now.toISOString(), verified: false }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (e) { return failure(e); }
}
