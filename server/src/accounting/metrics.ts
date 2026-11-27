import type { PayoutConfig } from "../config/defaults.js";

export type PayoutBand = "PREFERRED" | "ACCEPTABLE" | "OUTSIDE" | "NO_DATA";

/** Payout % = won / bet × 100. Null when nothing was bet. */
export function payoutPct(bet: number, won: number): number | null {
  return bet > 0 ? (won / bet) * 100 : null;
}

export function retentionPct(bet: number, won: number): number | null {
  const p = payoutPct(bet, won);
  return p === null ? null : 100 - p;
}

/** Reporting band for a payout %, using the config's configurable bands. */
export function bandOf(pct: number | null, c: PayoutConfig): PayoutBand {
  if (pct === null) return "NO_DATA";
  if (pct >= c.preferredBand.min && pct <= c.preferredBand.max) return "PREFERRED";
  if (pct >= c.acceptableBand.min && pct <= c.acceptableBand.max) return "ACCEPTABLE";
  return "OUTSIDE";
}

export interface WarmupStatus {
  active: boolean;
  roundsDone: number;
  roundsRequired: number;
}

export function warmupStatus(roundsWithBets: number, c: PayoutConfig): WarmupStatus {
  return {
    active: roundsWithBets < c.warmup.rounds,
    roundsDone: roundsWithBets,
    roundsRequired: c.warmup.rounds,
  };
}
