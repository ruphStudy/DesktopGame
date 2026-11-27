import { z } from "zod";
import type { PayoutConfig } from "./defaults.js";

const pct = z.number().min(0).max(100);
const band = z.object({ min: pct, max: pct }).refine((b) => b.min <= b.max, "band min must be <= max");

export const PayoutConfigSchema = z
  .object({
    // Parse-time fallback only; upgradeActiveConfig publishes a version with an explicit engine.
    resultEngine: z.enum(["UNIFORM_RANDOM_V1", "TARGET_BALANCED_V1"]).default("UNIFORM_RANDOM_V1"),
    multiplier: z.number().int().positive(),
    numbers: z.object({ min: z.number().int(), max: z.number().int() }),
    targetPayoutPct: pct,
    preferredBand: band,
    acceptableBand: band,
    warmup: z.object({
      rounds: z.number().int().min(0),
      // Absent in config versions published before Sprint 5 → 0 (rounds-only warm-up).
      minBetVolume: z.number().int().min(0).default(0),
      weight: z.number().min(0).max(1),
    }),
    timing: z.object({
      roundSeconds: z.number().int().min(30).max(24 * 3600),
      lockMs: z.number().int().min(0),
      spinDurationMs: z
        .object({ min: z.number().int().positive(), max: z.number().int().positive() })
        .refine((s) => s.min <= s.max, "spin min must be <= max"),
      revealHoldMs: z.number().int().min(0),
    }),
    limits: z
      .object({
        minBet: z.number().int().min(1),
        maxBetPerNumber: z.number().int().min(1),
        maxBetPerRound: z.number().int().min(1),
      })
      .refine((l) => l.minBet <= l.maxBetPerNumber && l.maxBetPerNumber <= l.maxBetPerRound, "limits out of order"),
  })
  .superRefine((c, ctx) => {
    // Approved game rules are fixed: numbers 1–10, 9× reward.
    if (c.numbers.min !== 1 || c.numbers.max !== 10) {
      ctx.addIssue({ code: "custom", path: ["numbers"], message: "numbers must be 1–10" });
    }
    if (c.multiplier !== 9) {
      ctx.addIssue({ code: "custom", path: ["multiplier"], message: "multiplier must be 9" });
    }
    if (c.preferredBand.min < c.acceptableBand.min || c.preferredBand.max > c.acceptableBand.max) {
      ctx.addIssue({ code: "custom", path: ["preferredBand"], message: "preferred band must sit inside acceptable band" });
    }
    if (c.targetPayoutPct < c.preferredBand.min || c.targetPayoutPct > c.preferredBand.max) {
      ctx.addIssue({ code: "custom", path: ["targetPayoutPct"], message: "target must sit inside preferred band" });
    }
    if (c.timing.lockMs >= c.timing.roundSeconds * 1000) {
      ctx.addIssue({ code: "custom", path: ["timing", "lockMs"], message: "lock window must be shorter than the round" });
    }
  });

export function parsePayoutConfig(value: unknown): PayoutConfig {
  return PayoutConfigSchema.parse(value);
}

/** Deep-merges overrides (e.g. simulation flags) onto a base config, then validates. */
export function withOverrides(base: PayoutConfig, overrides: DeepPartial<PayoutConfig>): PayoutConfig {
  return parsePayoutConfig(deepMerge(base, overrides));
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

function deepMerge<T>(base: T, patch: unknown): T {
  if (patch === undefined || patch === null || typeof patch !== "object" || Array.isArray(patch)) {
    return (patch === undefined ? base : patch) as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    out[k] = deepMerge(out[k], v);
  }
  return out as T;
}
