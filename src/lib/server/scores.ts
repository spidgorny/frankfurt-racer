import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { Challenge, HIGHWAY_SPEED, MAX_SPEED, PENALTY_SECONDS } from "../model";
import { HttpError } from "./http";
export const nicknameSchema = z.string().trim().min(2).max(20).regex(/^[\p{L}\p{N} _-]+$/u);
export const startSchema = z.object({ challengeId: z.string().max(140), nickname: nicknameSchema }).strict();
export const finishSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  durationMs: z.number().int().min(1000).max(7200000),
  distance: z.number().finite().min(1).max(240000),
  recoveries: z.number().int().min(0).max(100),
  penalties: z.number().int().min(0).max(1000).default(0)
}).strict();
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
export const runToken = () => randomBytes(32).toString("base64url");
export function validateFinish(challenge: Pick<Challenge, "minimumDistance">, input: z.input<typeof finishSchema>, startedAt: Date, now: Date) {
  const wall = now.getTime() - startedAt.getTime();
  const min = Math.max(0, challenge.minimumDistance - 10) / MAX_SPEED * 1000;
  if (wall < min || wall > 7200000 || input.durationMs < min ||
      input.durationMs > wall + input.recoveries * 3000 + (input.penalties ?? 0) * PENALTY_SECONDS * 1000 + 2000 ||
      input.distance < challenge.minimumDistance - 10 || input.distance > HIGHWAY_SPEED * input.durationMs / 1000 + 100) {
    throw new HttpError(422, "This score is outside the challenge's physical/time bounds. Saved locally only.");
  }
}
