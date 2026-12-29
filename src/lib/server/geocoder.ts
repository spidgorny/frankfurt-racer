import { z } from "zod";
import { HttpError } from "./http";
export const geocodeSchema = z.object({
  features: z.array(z.object({
    geometry: z.object({ type: z.literal("Point"), coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]) }),
    properties: z.object({ name: z.string().max(300).optional(), city: z.string().max(300).optional(),
      country: z.string().max(200).optional(), osm_value: z.string().max(100).optional() })
  })).max(30)
});
export async function geocode(query: string) {
  const base = process.env.TACHYON_URL;
  if (!base) throw new HttpError(503, "Tachyon is not configured. The bundled cities are still available.");
  const url = new URL(base);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new HttpError(503, "Invalid geocoder deployment configuration.");
  url.pathname = `${url.pathname.replace(/\/$/, "")}/api`;
  url.search = new URLSearchParams({ q: query, limit: "6", lang: "en", layer: "city" }).toString();
  const response = await fetch(url, {
    signal: AbortSignal.timeout(5000), redirect: "error", cache: "no-store",
    headers: process.env.TACHYON_TOKEN ? { Authorization: `Bearer ${process.env.TACHYON_TOKEN}` } : {}
  });
  if (!response.ok) throw new HttpError(502, "Tachyon could not complete this search. Try again later.");
  // Bound decoded response, not just Content-Length.
  const reader = response.body?.getReader();
  if (!reader) throw new HttpError(502, "Geocoder returned an empty response.");
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 128000) { await reader.cancel(); throw new HttpError(502, "Geocoder response exceeded its limit."); }
    chunks.push(value);
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new HttpError(502, "Tachyon returned invalid JSON."); }
  const parsed = geocodeSchema.safeParse(value);
  if (!parsed.success) throw new HttpError(502, "Tachyon returned an unsupported response.");
  return parsed.data.features.map(f => ({ name: f.properties.name || f.properties.city || "Unnamed city",
    country: f.properties.country || "", lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
}
