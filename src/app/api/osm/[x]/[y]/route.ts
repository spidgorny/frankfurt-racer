import { HttpError, failure, rateLimit } from "@/lib/server/http";
import { getTile } from "@/lib/server/osmTiles";
import { validTile } from "@/lib/tiles";
export const runtime = "nodejs";
export async function GET(req: Request, context: { params: Promise<{ x: string; y: string }> }) {
  try {
    const params = await context.params, x = Number(params.x), y = Number(params.y);
    if (!validTile(x, y)) throw new HttpError(400, "Unknown map tile.");
    // Cached map tiles must keep working while the database is down.
    await rateLimit(req, "osm", 120).catch(e => { if (e instanceof HttpError && e.status === 429) throw e; });
    return Response.json(await getTile(x, y), { headers: { "Cache-Control": "public, max-age=86400" } });
  } catch (e) { return failure(e); }
}
