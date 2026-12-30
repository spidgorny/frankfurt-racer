import { areaBounds, areaId, parseAreaId } from "@/lib/areas";
import { HttpError, failure, rateLimit } from "@/lib/server/http";
import { getTrams } from "@/lib/server/osmTiles";
export const runtime = "nodejs";
export async function GET(req: Request, context: { params: Promise<{ x: string; y: string }> }) {
  try {
    const params = await context.params, at = parseAreaId(areaId(Number(params.x), Number(params.y)));
    if (!at) throw new HttpError(400, "Unknown map area.");
    await rateLimit(req, "trams", 30).catch(e => { if (e instanceof HttpError && e.status === 429) throw e; });
    return Response.json(await getTrams(areaBounds(...at)), { headers: { "Cache-Control": "public, max-age=86400" } });
  } catch (e) { return failure(e); }
}
