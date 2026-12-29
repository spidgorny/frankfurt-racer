import { CITIES } from "@/lib/model";
import { failure, rateLimit } from "@/lib/server/http";
import { importsEnabled } from "@/lib/server/provider";
export async function GET(req: Request) {
  try {
    await rateLimit(req, "cities", 60);
    return Response.json({ cities: CITIES, provider: "Geofabrik / OpenStreetMap", liveGeocoder: !!process.env.TACHYON_URL, cityImports: importsEnabled() });
  } catch (e) { return failure(e); }
}
