// Outcome projection & target-range analysis (Sprint 5).
//
// Pure and deterministic: no database, network, clock, randomness, player identities
// or wallet balances. Same input → same output (and same inputHash). Reused by the
// Sprint 6 result engine and the Sprint 10 simulation runner.
//
// It projects every possible common outcome (1–10) and reports how each would move
// each machine's cumulative payout and the network's. It does NOT choose a number.
// Targets are long-run goals, never guarantees.

import { createHash } from "node:crypto";
import { bandOf, distanceToBand, payoutPct, retentionPct, warmupStatus, type PayoutBand } from "../accounting/metrics.js";

export const ANALYSIS_SCHEMA_VERSION = 1;
export const TARGET_DISCLAIMER =
  "Payout targets are long-run goals measured over many rounds. They are not guarantees for any round, day, machine or player.";

// ---------- Input snapshot (reproducible; stored for audit/replay) ----------

export interface AnalysisConfig {
  multiplier: number;
  numbers: { min: number; max: number };
  targetPayoutPct: number;
  preferredBand: { min: number; max: number };
  acceptableBand: { min: number; max: number };
  warmup: { rounds: number; minBetVolume: number };
}

export interface MachineSnapshot {
  machineId: string;
  /** Cumulative totals BEFORE this round (from machine_accounts). */
  cumBet: number;
  cumWon: number;
  roundsWithBets: number;
  warmupCompleted: boolean;
  /** This round's ACTIVE bid points per number; index 0 = number 1. */
  bets: number[];
  /** Largest single bid on this machine this round (optional diagnostic input). */
  largestBid?: number;
}

export interface AnalysisInput {
  schemaVersion: typeof ANALYSIS_SCHEMA_VERSION;
  roundId: string;
  configVersion: number;
  config: AnalysisConfig;
  machines: MachineSnapshot[];
}

// ---------- Output ----------

export type DiagnosticCode =
  | "ZERO_BID_ROUND"
  | "NEW_MACHINE"
  | "INSUFFICIENT_HISTORY"
  | "LOW_VOLUME_MACHINE"
  | "HIGH_VOLUME_MACHINE"
  | "EQUAL_BIDS"
  | "CONCENTRATED_BIDS"
  | "LARGE_BID"
  | "ROUND_PAYOUT_ABOVE_100"
  | "CUMULATIVE_PAYOUT_ABOVE_100"
  | "TARGET_NOT_MET"
  | "TARGET_UNREACHABLE_THIS_ROUND"
  | "NO_COMMON_OUTCOME_PREFERRED"
  | "NO_COMMON_OUTCOME_ACCEPTABLE";

export interface Diagnostic {
  code: DiagnosticCode;
  machineId?: string;
  number?: number;
  detail: string;
}

export interface MachineProjection {
  machineId: string;
  roundBet: number;
  roundWon: number;
  roundPayoutPct: number | null;
  projCumBet: number;
  projCumWon: number;
  projPayoutPct: number | null;
  projRetentionPct: number | null;
  deviationFromTarget: number | null; // percentage points, + = above target
  band: PayoutBand;
  /** Band the machine is judged against: acceptable during warm-up, preferred otherwise. */
  targetBand: "PREFERRED" | "ACCEPTABLE";
  distanceToTargetBand: number | null; // pp outside its target band (0 inside)
  withinTargetBand: boolean | null; // null = no data
  warmup: boolean;
}

export interface OutcomeProjection {
  number: number;
  roundPayout: number; // multiplier × all bets on this number
  roundPayoutPct: number | null; // vs all bets this round
  network: {
    projCumBet: number;
    projCumWon: number;
    weightedPayoutPct: number | null; // volume-weighted
    weightedRetentionPct: number | null;
    meanMachinePayoutPct: number | null; // unweighted mean of machines with data
    deviationFromTarget: number | null;
    band: PayoutBand;
  };
  machines: MachineProjection[];
  machinesWithinTarget: number; // participating machines only
  machinesOutsideTarget: number;
  allWithinTargetBand: boolean; // every participating machine inside its target band
  allWithinAcceptable: boolean;
  maxDistanceToTargetBand: number; // worst machine, pp
  sumDistanceToTargetBand: number;
}

export interface MachineCurrent {
  machineId: string;
  cumBet: number;
  cumWon: number;
  payoutPct: number | null;
  retentionPct: number | null;
  band: PayoutBand;
  warmup: boolean;
  roundBet: number;
  volumeShare: number; // of network projected volume
}

export interface AnalysisResult {
  schemaVersion: typeof ANALYSIS_SCHEMA_VERSION;
  inputHash: string;
  roundId: string;
  configVersion: number;
  targetPayoutPct: number;
  targetRetentionPct: number;
  targetsAreGuarantees: false;
  disclaimer: string;
  round: { totalBet: number; perNumber: number[]; participatingMachines: number };
  current: {
    machines: MachineCurrent[];
    network: { cumBet: number; cumWon: number; weightedPayoutPct: number | null; meanMachinePayoutPct: number | null; band: PayoutBand };
  };
  outcomes: OutcomeProjection[];
  feasibility: {
    outcomesAllWithinTarget: number[];
    outcomesAllWithinAcceptable: number[];
    commonOutcomeSatisfiesAll: boolean;
  };
  diagnostics: Diagnostic[];
}

// ---------- Validation & canonical form ----------

function assertInput(input: AnalysisInput): void {
  const n = input.config.numbers.max - input.config.numbers.min + 1;
  if (input.schemaVersion !== ANALYSIS_SCHEMA_VERSION) throw new Error("unsupported analysis schemaVersion");
  if (!Number.isInteger(input.config.multiplier) || input.config.multiplier <= 0) throw new Error("invalid multiplier");
  const ids = new Set<string>();
  for (const m of input.machines) {
    if (ids.has(m.machineId)) throw new Error(`duplicate machine ${m.machineId}`);
    ids.add(m.machineId);
    if (m.bets.length !== n) throw new Error(`machine ${m.machineId}: bets must have ${n} entries`);
    for (const v of [m.cumBet, m.cumWon, m.roundsWithBets, ...m.bets]) {
      if (!Number.isSafeInteger(v) || v < 0) throw new Error(`machine ${m.machineId}: values must be non-negative integers`);
    }
  }
}

/** Canonical input (machines sorted by id) so ordering never changes the result. */
export function canonicalInput(input: AnalysisInput): AnalysisInput {
  return { ...input, machines: [...input.machines].sort((a, b) => (a.machineId < b.machineId ? -1 : a.machineId > b.machineId ? 1 : 0)) };
}

export function hashInput(input: AnalysisInput): string {
  return createHash("sha256").update(stableStringify(canonicalInput(input))).digest("hex");
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

// ---------- Thresholds for diagnostics ----------

const LOW_VOLUME_SHARE = 0.01; // < 1 % of network volume
const HIGH_VOLUME_SHARE = 0.5; // > 50 % of network volume (with ≥ 2 machines)
const CONCENTRATION_SHARE = 0.8; // ≥ 80 % of a machine's round bet on one number
const LARGE_BID_SHARE = 0.5; // one number's bet ≥ 50 % of the machine's prior cumulative bet

const round2 = (x: number | null) => (x === null ? null : Math.round(x * 1e6) / 1e6);

// ---------- Analysis ----------

export function analyzeOutcomes(rawInput: AnalysisInput): AnalysisResult {
  assertInput(rawInput);
  const input = canonicalInput(rawInput);
  const { config } = input;
  const numbers: number[] = [];
  for (let n = config.numbers.min; n <= config.numbers.max; n++) numbers.push(n);
  const idx = (n: number) => n - config.numbers.min;

  const perNumber = numbers.map((n) => input.machines.reduce((s, m) => s + m.bets[idx(n)], 0));
  const totalBet = perNumber.reduce((s, v) => s + v, 0);
  const roundBetOf = (m: MachineSnapshot) => m.bets.reduce((s, v) => s + v, 0);
  const networkCumBet = input.machines.reduce((s, m) => s + m.cumBet, 0);
  const networkCumWon = input.machines.reduce((s, m) => s + m.cumWon, 0);
  const projNetworkBet = networkCumBet + totalBet;

  const warm = (m: MachineSnapshot) =>
    warmupStatus({ roundsWithBets: m.roundsWithBets, cumBet: m.cumBet, warmupCompletedAt: m.warmupCompleted ? new Date(0) : null }, config.warmup)
      .active;

  const meanOf = (vals: (number | null)[]) => {
    const xs = vals.filter((v): v is number => v !== null);
    return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null;
  };

  // Current state (before this round).
  const currentMachines: MachineCurrent[] = input.machines.map((m) => {
    const p = payoutPct(m.cumBet, m.cumWon);
    return {
      machineId: m.machineId,
      cumBet: m.cumBet,
      cumWon: m.cumWon,
      payoutPct: round2(p),
      retentionPct: round2(retentionPct(m.cumBet, m.cumWon)),
      band: bandOf(p, config),
      warmup: warm(m),
      roundBet: roundBetOf(m),
      volumeShare: projNetworkBet > 0 ? (m.cumBet + roundBetOf(m)) / projNetworkBet : 0,
    };
  });
  const currentNetworkPct = payoutPct(networkCumBet, networkCumWon);

  // Every possible common outcome.
  const outcomes: OutcomeProjection[] = numbers.map((n) => {
    const machines: MachineProjection[] = input.machines.map((m) => {
      const roundBet = roundBetOf(m);
      const roundWon = m.bets[idx(n)] * config.multiplier;
      const projCumBet = m.cumBet + roundBet;
      const projCumWon = m.cumWon + roundWon;
      const p = payoutPct(projCumBet, projCumWon);
      const isWarm = warm(m);
      const target = isWarm ? config.acceptableBand : config.preferredBand;
      return {
        machineId: m.machineId,
        roundBet,
        roundWon,
        roundPayoutPct: round2(payoutPct(roundBet, roundWon)),
        projCumBet,
        projCumWon,
        projPayoutPct: round2(p),
        projRetentionPct: round2(retentionPct(projCumBet, projCumWon)),
        deviationFromTarget: round2(p === null ? null : p - config.targetPayoutPct),
        band: bandOf(p, config),
        targetBand: isWarm ? "ACCEPTABLE" : "PREFERRED",
        distanceToTargetBand: round2(p === null ? null : distanceToBand(p, target)),
        withinTargetBand: p === null ? null : distanceToBand(p, target) === 0,
        warmup: isWarm,
      };
    });
    // Feasibility is judged on participating machines only: idle machines are unaffected by any outcome
    // (they still count in network figures).
    const withData = machines.filter((m) => m.projPayoutPct !== null && m.roundBet > 0);
    const roundPayout = perNumber[idx(n)] * config.multiplier;
    const projCumWon = networkCumWon + roundPayout;
    const wp = payoutPct(projNetworkBet, projCumWon);
    const distances = withData.map((m) => m.distanceToTargetBand as number);
    return {
      number: n,
      roundPayout,
      roundPayoutPct: round2(payoutPct(totalBet, roundPayout)),
      network: {
        projCumBet: projNetworkBet,
        projCumWon,
        weightedPayoutPct: round2(wp),
        weightedRetentionPct: round2(retentionPct(projNetworkBet, projCumWon)),
        meanMachinePayoutPct: round2(meanOf(machines.map((m) => m.projPayoutPct))),
        deviationFromTarget: round2(wp === null ? null : wp - config.targetPayoutPct),
        band: bandOf(wp, config),
      },
      machines,
      machinesWithinTarget: withData.filter((m) => m.withinTargetBand).length,
      machinesOutsideTarget: withData.filter((m) => !m.withinTargetBand).length,
      allWithinTargetBand: withData.every((m) => m.withinTargetBand),
      allWithinAcceptable: withData.every((m) => m.band === "PREFERRED" || m.band === "ACCEPTABLE"),
      maxDistanceToTargetBand: round2(distances.length ? Math.max(...distances) : 0) as number,
      sumDistanceToTargetBand: round2(distances.reduce((s, d) => s + d, 0)) as number,
    };
  });

  // Diagnostics.
  const diagnostics: Diagnostic[] = [];
  const participating = input.machines.filter((m) => roundBetOf(m) > 0);
  if (totalBet === 0) diagnostics.push({ code: "ZERO_BID_ROUND", detail: "No bids this round: every outcome pays 0 and leaves all percentages unchanged." });

  for (const m of input.machines) {
    const cur = currentMachines.find((c) => c.machineId === m.machineId)!;
    const roundBet = roundBetOf(m);
    if (m.cumBet === 0 && m.roundsWithBets === 0) {
      diagnostics.push({ code: "NEW_MACHINE", machineId: m.machineId, detail: "No settled history yet; this round's result alone will set its payout percentage." });
    }
    if (cur.warmup) {
      diagnostics.push({
        code: "INSUFFICIENT_HISTORY",
        machineId: m.machineId,
        detail: `In warm-up (${m.roundsWithBets}/${config.warmup.rounds} rounds, ${m.cumBet}/${config.warmup.minBetVolume} points); percentages are volatile and judged against the acceptable range.`,
      });
    }
    if (input.machines.length > 1 && projNetworkBet > 0) {
      if (cur.volumeShare < LOW_VOLUME_SHARE) diagnostics.push({ code: "LOW_VOLUME_MACHINE", machineId: m.machineId, detail: `${(cur.volumeShare * 100).toFixed(2)}% of network volume.` });
      if (cur.volumeShare > HIGH_VOLUME_SHARE) diagnostics.push({ code: "HIGH_VOLUME_MACHINE", machineId: m.machineId, detail: `${(cur.volumeShare * 100).toFixed(1)}% of network volume; it dominates the weighted network figure.` });
    }
    if (roundBet > 0) {
      const nonZero = m.bets.filter((b) => b > 0);
      if (nonZero.length === m.bets.length && nonZero.every((b) => b === nonZero[0])) {
        diagnostics.push({
          code: "EQUAL_BIDS",
          machineId: m.machineId,
          detail: `Equal bids on all numbers: every outcome pays ${config.multiplier}/${m.bets.length} of the round bet (${((config.multiplier / m.bets.length) * 100).toFixed(0)}%) on this machine.`,
        });
      }
      const top = Math.max(...m.bets);
      if (top / roundBet >= CONCENTRATION_SHARE && nonZero.length < m.bets.length) {
        diagnostics.push({ code: "CONCENTRATED_BIDS", machineId: m.machineId, number: m.bets.indexOf(top) + config.numbers.min, detail: `${((top / roundBet) * 100).toFixed(0)}% of this machine's round bet is on one number.` });
      }
      const largest = Math.max(m.largestBid ?? 0, top);
      if (m.cumBet > 0 && largest >= m.cumBet * LARGE_BID_SHARE) {
        diagnostics.push({ code: "LARGE_BID", machineId: m.machineId, detail: `A ${largest}-point stake is ≥ ${LARGE_BID_SHARE * 100}% of the machine's prior cumulative bets (${m.cumBet}).` });
      }
    }
    if (cur.payoutPct !== null && cur.payoutPct > 100) {
      diagnostics.push({ code: "CUMULATIVE_PAYOUT_ABOVE_100", machineId: m.machineId, detail: `Cumulative payout is ${cur.payoutPct.toFixed(2)}%.` });
    }
    const targetBand = cur.warmup ? config.acceptableBand : config.preferredBand;
    if (cur.payoutPct !== null && distanceToBand(cur.payoutPct, targetBand) > 0) {
      diagnostics.push({ code: "TARGET_NOT_MET", machineId: m.machineId, detail: `Cumulative payout ${cur.payoutPct.toFixed(2)}% is outside its target range ${targetBand.min}–${targetBand.max}%.` });
    }
    if (roundBet > 0 && outcomes.every((o) => o.machines.find((x) => x.machineId === m.machineId)!.withinTargetBand === false)) {
      diagnostics.push({ code: "TARGET_UNREACHABLE_THIS_ROUND", machineId: m.machineId, detail: "No outcome puts this machine inside its target range this round." });
    }
  }
  for (const o of outcomes) {
    if (totalBet > 0 && o.roundPayout > totalBet) {
      diagnostics.push({ code: "ROUND_PAYOUT_ABOVE_100", number: o.number, detail: `Outcome ${o.number} pays ${o.roundPayout} against ${totalBet} bid (${o.roundPayoutPct?.toFixed(1)}%).` });
    }
  }

  const allTarget = outcomes.filter((o) => o.allWithinTargetBand).map((o) => o.number);
  const allAcceptable = outcomes.filter((o) => o.allWithinAcceptable).map((o) => o.number);
  if (participating.length > 0 && allTarget.length === 0) {
    diagnostics.push({ code: "NO_COMMON_OUTCOME_PREFERRED", detail: "No single common outcome keeps every machine inside its target range." });
  }
  if (participating.length > 0 && allAcceptable.length === 0) {
    diagnostics.push({ code: "NO_COMMON_OUTCOME_ACCEPTABLE", detail: "No single common outcome keeps every machine inside the acceptable range (60–80%)." });
  }

  return {
    schemaVersion: ANALYSIS_SCHEMA_VERSION,
    inputHash: hashInput(input),
    roundId: input.roundId,
    configVersion: input.configVersion,
    targetPayoutPct: config.targetPayoutPct,
    targetRetentionPct: 100 - config.targetPayoutPct,
    targetsAreGuarantees: false,
    disclaimer: TARGET_DISCLAIMER,
    round: { totalBet, perNumber, participatingMachines: participating.length },
    current: {
      machines: currentMachines,
      network: {
        cumBet: networkCumBet,
        cumWon: networkCumWon,
        weightedPayoutPct: round2(currentNetworkPct),
        meanMachinePayoutPct: round2(meanOf(currentMachines.map((m) => m.payoutPct))),
        band: bandOf(currentNetworkPct, config),
      },
    },
    outcomes,
    feasibility: {
      outcomesAllWithinTarget: allTarget,
      outcomesAllWithinAcceptable: allAcceptable,
      commonOutcomeSatisfiesAll: allTarget.length > 0,
    },
    diagnostics,
  };
}
