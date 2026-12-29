import { failure, HttpError, rateLimit } from "@/lib/server/http";
import { geocode } from "@/lib/server/geocoder";
import { CITIES } from "@/lib/model";
export const runtime = "nodejs";
export async function GET(req: Request) {
  try {
    await rateLimit(req, "search", 25);
    const params = new URL(req.url).searchParams, q = params.get("q")?.trim() || "";
    if (q.length < 2 || q.length > 80 || /[\u0000-\u001f]/.test(q) || [...params.keys()].some(k => k !== "q"))
      throw new HttpError(400, "Search with 2–80 characters; only q is accepted.");
    const results = await geocode(q);
    return Response.json({ results: results.map(r => ({
      ...r, city: CITIES.find(c => Math.hypot(c.lat - r.lat, c.lon - r.lon) < .02)?.id ?? null
    })) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) { return failure(e); }
}
