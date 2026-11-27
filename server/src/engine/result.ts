// Versioned result engines. Pure: no DB, network or clock.
// Reused by round settlement and the Sprint 10 simulation runner.
//
// Both engines use the same commit-reveal seed:
//   - At round open the server draws a 256-bit secret seed and publishes
//     commitment = SHA-256(seed) in the round snapshot (before any bid).
//   - Any randomness is HMAC-SHA256(seed, label:counter), rejection-sampled (no bias).
//   - After settlement the seed is revealed; anyone can recompute the result.
//
// UNIFORM_RANDOM_V1  — random mode: each number 1/10, ignores bids.
// TARGET_BALANCED_V1 — disclosed strategy mode: bid-dependent selection that
//   minimises a published cost over all machines' projected cumulative payouts
//   (Sprint 5 analysis). Equal-cost numbers are broken by the seeded draw.
//   Its rules text (config/rules.ts) states plainly that results are NOT random.

import { createHash, createHmac, randomBytes } from "node:crypto";
import { distanceToBand } from "../accounting/metrics.js";
import { analyzeOutcomes, type AnalysisInput } from "./analysis.js";

export type ResultEngineId = "UNIFORM_RANDOM_V1" | "TARGET_BALANCED_V1";

export interface StrategyParams {
  targetPayoutPct: number;
  preferredBand: { min: number; max: number };
  acceptableBand: { min: number; max: number };
  warmupWeight: number; // 0..1
}

export interface ResultContext {
  roundId: string;
  seed: string; // hex
  numbers: { min: number; max: number };
  /** Required by bid-dependent engines; ignored by the random engine. */
  input?: AnalysisInput;
  strategy?: StrategyParams;
}

export interface ResultSelection {
  winningNumber: number;
  proof: {
    method: string;
    commitment: string;
    counter: number;
    costs?: { number: number; cost: number }[];
    minCost?: number;
    tieSet?: number[];
  };
}

export interface ResultEngine {
  readonly id: ResultEngineId;
  readonly version: number;
  /** True for disclosed strategy engines; random engines ignore all bid data. */
  readonly usesBids: boolean;
  select(ctx: ResultContext): ResultSelection;
}

export function generateSeed(): string {
  return randomBytes(32).toString("hex");
}

export function seedCommitment(seed: string): string {
  return createHash("sha256").update(seed, "utf8").digest("hex");
}

/** Uniform integer in [0, n) from the seed and a label, without modulo bias. */
export function deriveUniform(seed: string, label: string, n: number): { value: number; counter: number } {
  if (!Number.isInteger(n) || n <= 0 || n > 2 ** 32) throw new Error("invalid range");
  const limit = Math.floor(2 ** 32 / n) * n;
  for (let counter = 0; counter < 1000; counter++) {
    const v = createHmac("sha256", seed).update(`${label}:${counter}`).digest().readUInt32BE(0);
    if (v < limit) return { value: v % n, counter };
  }
  throw new Error("rejection sampling exhausted"); // probability < 1e-300
}

export const UNIFORM_RANDOM_V1: ResultEngine = {
  id: "UNIFORM_RANDOM_V1",
  version: 1,
  usesBids: false,
  select(ctx) {
    const n = ctx.numbers.max - ctx.numbers.min + 1;
    const { value, counter } = deriveUniform(ctx.seed, ctx.roundId, n);
    return {
      winningNumber: ctx.numbers.min + value,
      proof: { method: "HMAC-SHA256(seed, roundId:counter) uint32, rejection sampled", commitment: seedCommitment(ctx.seed), counter },
    };
  },
};

// ---------- TARGET_BALANCED_V1 (disclosed strategy) ----------

/** Published cost weights (documented in rules and docs). */
export const STRATEGY_WEIGHTS = {
  outsideAcceptable: 4, // extra weight per pp² beyond the acceptable band
  network: 0.5, // weight of the volume-weighted network term
  tieTolerance: 1e-9,
} as const;

/**
 * cost(n) = Σ_m s_m · k_m · [ D(p_m, T_m)² + 4 · D(p_m, A)² ]  +  0.5 · D(P, Pref)²
 *   p_m  projected cumulative payout % of participating machine m if n wins
 *   s_m  m's share of projected cumulative bid volume among participating machines
 *   k_m  1, or the warm-up weight while m is in warm-up
 *   T_m  preferred band (65–75), or acceptable band (60–80) during warm-up
 *   A    acceptable band;  D(x, band) = pp outside the band (0 inside)
 *   P    projected volume-weighted network payout % (all machines)
 * Lowest cost wins; numbers within tieTolerance of the lowest are drawn with the seed.
 */
export function strategyCosts(input: AnalysisInput, p: StrategyParams): { number: number; cost: number }[] {
  const analysis = analyzeOutcomes(input);
  return analysis.outcomes.map((o) => {
    const part = o.machines.filter((m) => m.roundBet > 0 && m.projPayoutPct !== null);
    const vol = part.reduce((s, m) => s + m.projCumBet, 0);
    let cost = 0;
    for (const m of part) {
      const pct = m.projPayoutPct as number;
      const k = m.warmup ? p.warmupWeight : 1;
      const target = m.warmup ? p.acceptableBand : p.preferredBand;
      const share = vol > 0 ? m.projCumBet / vol : 0;
      cost += share * k * (distanceToBand(pct, target) ** 2 + STRATEGY_WEIGHTS.outsideAcceptable * distanceToBand(pct, p.acceptableBand) ** 2);
    }
    if (o.network.weightedPayoutPct !== null && part.length > 0) {
      cost += STRATEGY_WEIGHTS.network * distanceToBand(o.network.weightedPayoutPct, p.preferredBand) ** 2;
    }
    return { number: o.number, cost: Math.round(cost * 1e9) / 1e9 };
  });
}

export const TARGET_BALANCED_V1: ResultEngine = {
  id: "TARGET_BALANCED_V1",
  version: 1,
  usesBids: true,
  select(ctx) {
    if (!ctx.input || !ctx.strategy) throw new Error("TARGET_BALANCED_V1 requires analysis input and strategy params");
    if (ctx.input.roundId !== ctx.roundId) throw new Error("input round mismatch");
    const costs = strategyCosts(ctx.input, ctx.strategy);
    const minCost = Math.min(...costs.map((c) => c.cost));
    const tieSet = costs.filter((c) => c.cost <= minCost + STRATEGY_WEIGHTS.tieTolerance).map((c) => c.number);
    const { value, counter } = deriveUniform(ctx.seed, `${ctx.roundId}:tie`, tieSet.length);
    return {
      winningNumber: tieSet[value],
      proof: {
        method: "min published cost over all machines' projected payouts; ties: HMAC-SHA256(seed, roundId:tie:counter)",
        commitment: seedCommitment(ctx.seed),
        counter,
        costs,
        minCost,
        tieSet,
      },
    };
  },
};

/** Spin length from the same seed (label "<roundId>:spin") so a retried resolution is identical. */
export function deriveSpinDurationMs(seed: string, roundId: string, range: { min: number; max: number }): number {
  return range.min + deriveUniform(seed, `${roundId}:spin`, range.max - range.min + 1).value;
}

const ENGINES: Record<ResultEngineId, ResultEngine> = { UNIFORM_RANDOM_V1, TARGET_BALANCED_V1 };

export function getResultEngine(id: string): ResultEngine {
  const e = ENGINES[id as ResultEngineId];
  if (!e) throw new Error(`unknown result engine ${id}`);
  return e;
}

/** Independent verification from the revealed seed (and, for strategy mode, the stored input snapshot). */
export function verifyResult(input: {
  engineId: string;
  roundId: string;
  seed: string;
  commitment: string | null;
  numbers: { min: number; max: number };
  winningNumber: number;
  analysisInput?: AnalysisInput;
  strategy?: StrategyParams;
}) {
  const commitmentOk = input.commitment === null ? null : seedCommitment(input.seed) === input.commitment;
  const recomputed = getResultEngine(input.engineId).select({
    roundId: input.roundId,
    seed: input.seed,
    numbers: input.numbers,
    input: input.analysisInput,
    strategy: input.strategy,
  }).winningNumber;
  return { commitmentOk, recomputedNumber: recomputed, numberOk: recomputed === input.winningNumber };
}
