import type { PayoutConfig } from "../config/defaults.js";
import type { PoolClient } from "../db/pool.js";
import type { RoundRow } from "./repo.js";

/** Outcome of resolving a round (commit-then-reveal, architecture §7.4). */
export interface ResolvedOutcome {
  winningNumber: number;
  spinDurationMs: number;
}

/**
 * Result + settlement hook, implemented in Sprint 6.
 *
 * Called by the scheduler inside the round's transaction while the round row is
 * locked FOR UPDATE in phase RESOLVING (bidding is closed). An implementation must,
 * in that same transaction: select the number, write `round_results`, credit
 * winning bids, mark bids WON/LOST and record machine accounting. The scheduler
 * then moves the round to SPINNING with the returned timing.
 *
 * Returning null leaves the round in RESOLVING; it is retried on every tick and
 * survives restarts. Nothing is ever fabricated.
 */
export interface RoundResolution {
  resolve(tx: PoolClient, round: RoundRow, config: PayoutConfig): Promise<ResolvedOutcome | null>;
}

/** Sprint 4 default: no result selection exists yet, so rounds wait in RESOLVING. */
export const PENDING_RESOLUTION: RoundResolution = {
  resolve: async () => null,
};
