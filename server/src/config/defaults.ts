// Default server-owned payout/round config (architecture §4.7, §7.3).
// Values become version 1 of `payout_config`; admins publish new versions,
// and the simulation passes overrides. Defaults only, no loading logic yet.

export interface PayoutConfig {
  /** Result engine (src/engine/result.ts). Published rules are generated for it. */
  resultEngine: "UNIFORM_RANDOM_V1" | "TARGET_BALANCED_V1";
  multiplier: number;
  numbers: { min: number; max: number };
  targetPayoutPct: number;
  preferredBand: { min: number; max: number };
  acceptableBand: { min: number; max: number };
  warmup: {
    rounds: number; // settled rounds with bets on the machine
    minBetVolume: number; // cumulative bid points on the machine
    weight: number; // cost weight during warm-up (0..1), used by Sprint 6
  };
  timing: {
    roundSeconds: number;
    lockMs: number;
    spinDurationMs: { min: number; max: number };
    revealHoldMs: number;
  };
  limits: { minBet: number; maxBetPerNumber: number; maxBetPerRound: number };
}

export const DEFAULT_PAYOUT_CONFIG: PayoutConfig = {
  // Approved strategy-game mode (disclosed, bid-dependent). UNIFORM_RANDOM_V1 remains a supported mode.
  resultEngine: "TARGET_BALANCED_V1",
  multiplier: 9,
  numbers: { min: 1, max: 10 },
  targetPayoutPct: 70,
  preferredBand: { min: 65, max: 75 },
  acceptableBand: { min: 60, max: 80 },
  // Warm-up ends when BOTH thresholds are met, once per machine (never restarts).
  warmup: { rounds: 300, minBetVolume: 10000, weight: 0.5 },
  timing: {
    roundSeconds: 900,
    lockMs: 5000,
    spinDurationMs: { min: 6500, max: 7500 },
    revealHoldMs: 5000,
  },
  limits: { minBet: 1, maxBetPerNumber: 10000, maxBetPerRound: 50000 },
};
