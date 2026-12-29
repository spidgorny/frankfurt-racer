import { z } from "zod";

export const pointSchema = z.tuple([z.number().finite(), z.number().finite()]);
const tagsSchema = z.record(z.string().max(100), z.string().max(500));
export const snapshotSchema = z.object({
  schema: z.literal(1),
  city: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/),
  name: z.string().min(1).max(100),
  version: z.string().regex(/^[a-z0-9-]{4,90}$/),
  origin: pointSchema,
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  provenance: z.object({
    provider: z.string(), source: z.url(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
    timestamp: z.string(), license: z.literal("ODbL-1.0"),
    attribution: z.string(), importer: z.string()
  }),
  nodes: z.record(z.string(), pointSchema),
  roads: z.array(z.object({ id: z.string(), nodes: z.array(z.string()).min(2), tags: tagsSchema })).max(25000),
  buildings: z.array(z.object({
    id: z.string(), tags: tagsSchema,
    polygons: z.array(z.object({ outer: z.array(pointSchema).min(4), holes: z.array(z.array(pointSchema)) }))
  })).max(25000),
  water: z.array(z.object({ outer: z.array(pointSchema).min(4), holes: z.array(z.array(pointSchema)) })).max(2000).optional(),
  barriers: z.array(pointSchema).max(20000).optional(),
  restrictions: z.array(z.tuple([z.string(), z.string(), z.string(), z.enum(["no", "only"])])).max(10000).optional(),
  pois: z.array(z.tuple([z.enum(["museum", "landmark", "charging"]), z.number(), z.number(), z.string().max(200)])).max(5000).optional()
});
export type Snapshot = z.infer<typeof snapshotSchema>;
export type Point = [number, number];
export const RULES = "sim-v10";
export const PENALTY_SECONDS = 5;
export const MODES = { tour: "Sightseeing tour", chargers: "Charger run" } as const;
export type Mode = keyof typeof MODES;
export const STEP = 1 / 60;
export const MAX_SPEED = 32;
export const HIGHWAY_SPEED = 55;
export type Challenge = {
  id: string; seed: number; snapshot: string; rules: string;
  start: string; end: string; shortest: number; alternate: number; minimumDistance: number;
  mode?: Mode; checkpoints?: { node: string; name: string; kind: string }[];
  custom?: boolean;
};
export const CITIES = [
  { id: "frankfurt", name: "Frankfurt am Main", detail: "Innenstadt · Germany", lat: 50.111, lon: 8.681 },
  { id: "offenbach", name: "Offenbach am Main", detail: "City centre · Germany", lat: 50.103, lon: 8.765 },
  { id: "hanau", name: "Hanau", detail: "City centre · Germany", lat: 50.133, lon: 8.917 },
  { id: "darmstadt", name: "Darmstadt", detail: "City centre · Germany", lat: 49.872, lon: 8.652 },
  { id: "wiesbaden", name: "Wiesbaden", detail: "City centre · Germany", lat: 50.079, lon: 8.241 },
  { id: "bad-homburg", name: "Bad Homburg", detail: "City centre · Germany", lat: 50.227, lon: 8.618 }
];
