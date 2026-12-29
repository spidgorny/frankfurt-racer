import { failure, rateLimit } from "@/lib/server/http";
import { storedSnapshot } from "@/lib/server/snapshots";
export const runtime = "nodejs";
export async function GET(req: Request, context: { params: Promise<{ version: string }> }) {
  try {
    await rateLimit(req, "snapshot", 30);
    const { version } = await context.params;
    return Response.json(await storedSnapshot(version), {
      headers: { "Cache-Control": "public, max-age=31536000, immutable" }
    });
  } catch (e) { return failure(e); }
}
