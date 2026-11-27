// Pure accounting formulas (no I/O). Shared by reports, the analysis engine and simulation.

export type PayoutBand = "PREFERRED" | "ACCEPTABLE" | "OUTSIDE" | "NO_DATA";

export interface Bands {
  preferredBand: { min: number; max: number };
  acceptableBand: { min: number; max: number };
}

export interface WarmupThresholds {
  rounds: number;
  minBetVolume: number;
}

/** Payout % = won / bet × 100. Null when nothing was bet. */
export function payoutPct(bet: number, won: number): number | null {
  return bet > 0 ? (won / bet) * 100 : null;
}

/** Retention % = (bet − won) / bet × 100 = 100 − payout %. Can be negative when payout > 100%. */
export function retentionPct(bet: number, won: number): number | null {
  const p = payoutPct(bet, won);
  return p === null ? null : 100 - p;
}

export interface Totals {
  bet: number;
  won: number;
  retained: number;
  payoutPct: number | null;
  retentionPct: number | null;
}

export function totals(bet: number, won: number): Totals {
  return { bet, won, retained: bet - won, payoutPct: payoutPct(bet, won), retentionPct: retentionPct(bet, won) };
}

/** Reporting band for a payout %. */
export function bandOf(pct: number | null, c: Bands): PayoutBand {
  if (pct === null) return "NO_DATA";
  if (pct >= c.preferredBand.min && pct <= c.preferredBand.max) return "PREFERRED";
  if (pct >= c.acceptableBand.min && pct <= c.acceptableBand.max) return "ACCEPTABLE";
  return "OUTSIDE";
}

/** Percentage points outside a band (0 inside). */
export function distanceToBand(pct: number, band: { min: number; max: number }): number {
  if (pct < band.min) return band.min - pct;
  if (pct > band.max) return pct - band.max;
  return 0;
}

export interface WarmupStatus {
  active: boolean;
  completedAt: string | null;
  roundsDone: number;
  roundsRequired: number;
  volumeDone: number;
  volumeRequired: number;
  progress: number; // 0..1, the lower of the two thresholds
}

/**
 * Warm-up per machine. Ends once both thresholds are met; `completedAt` (persisted on
 * machine_accounts) makes it permanent, so it never restarts daily, after inactivity,
 * reconnects or later threshold changes.
 */
export function warmupStatus(
  account: { roundsWithBets: number; cumBet: number; warmupCompletedAt: Date | string | null },
  t: WarmupThresholds,
): WarmupStatus {
  const completedAt = account.warmupCompletedAt ? new Date(account.warmupCompletedAt).toISOString() : null;
  const roundsProgress = t.rounds > 0 ? Math.min(1, account.roundsWithBets / t.rounds) : 1;
  const volumeProgress = t.minBetVolume > 0 ? Math.min(1, account.cumBet / t.minBetVolume) : 1;
  const met = roundsProgress >= 1 && volumeProgress >= 1;
  return {
    active: !completedAt && !met,
    completedAt,
    roundsDone: account.roundsWithBets,
    roundsRequired: t.rounds,
    volumeDone: account.cumBet,
    volumeRequired: t.minBetVolume,
    progress: completedAt ? 1 : Math.min(roundsProgress, volumeProgress),
  };
}

export function isWarmupComplete(account: { roundsWithBets: number; cumBet: number; warmupCompletedAt: Date | string | null }, t: WarmupThresholds): boolean {
  return !warmupStatus(account, t).active;
}
