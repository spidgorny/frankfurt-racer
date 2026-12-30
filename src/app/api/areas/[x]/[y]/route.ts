import { areaId, parseAreaId } from "@/lib/areas";
import { HttpError, failure, rateLimit } from "@/lib/server/http";
import { loadArea } from "@/lib/server/mapTiles";
export const runtime = "nodejs";
export async function GET(req: Request, context: { params: Promise<{ x: string; y: string }> }) {
  try {
    const params = await context.params, at = parseAreaId(areaId(Number(params.x), Number(params.y)));
    if (!at) throw new HttpError(400, "Unknown map area.");
    // Cached map areas must keep working while the database is down.
    await rateLimit(req, "area", 30).catch(e => { if (e instanceof HttpError && e.status === 429) throw e; });
    return Response.json(await loadArea(...at), { headers: { "Cache-Control": "public, max-age=3600" } });
  } catch (e) { return failure(e); }
}
