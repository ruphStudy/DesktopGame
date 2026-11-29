import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bandOf, distanceToBand, isWarmupComplete, payoutPct, retentionPct } from "../accounting/metrics.js";
import { bucketStart, type Bucket } from "../accounting/periodReport.js";
import type { PayoutConfig } from "../config/defaults.js";
import { getActiveConfig } from "../config/service.js";
import type { Pool } from "../db/pool.js";
import { TARGET_DISCLAIMER } from "../engine/analysis.js";
import type { CheckResult } from "./checks.js";
import { detUuid } from "./rng.js";
import type { RunStats, SimConfig } from "./runner.js";
import { planMachines } from "./scenarios.js";

// Simulation reports (Sprint 10): machine-wise day/week/month/cumulative tables, observed payout
// distributions, deviation from the reference bands, and target-feasibility statistics.
// Observed values only: targets and bands are references, never guarantees.

type Num = number | null;
const r2 = (v: Num) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);

export function describe(values: number[]) {
  const xs = [...values].sort((a, b) => a - b);
  const n = xs.length;
  if (!n) return { n: 0 };
  const q = (p: number) => {
    const i = (n - 1) * p;
    const lo = Math.floor(i);
    return xs[lo] + (xs[Math.min(n - 1, lo + 1)] - xs[lo]) * (i - lo);
  };
  const mean = xs.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / n);
  return { n, mean: r2(mean), sd: r2(sd), min: r2(xs[0]), p5: r2(q(0.05)), p25: r2(q(0.25)), median: r2(q(0.5)), p75: r2(q(0.75)), p95: r2(q(0.95)), max: r2(xs[n - 1]) };
}

function histogram(values: number[], width = 5, cap = 150) {
  const h: Record<string, number> = {};
  for (const v of values) {
    const lo = Math.min(cap, Math.floor(v / width) * width);
    const k = lo >= cap ? `${cap}+` : `${lo}-${lo + width}`;
    h[k] = (h[k] ?? 0) + 1;
  }
  return h;
}

function bandSummary(pcts: number[], c: PayoutConfig) {
  const counts = { PREFERRED: 0, ACCEPTABLE: 0, OUTSIDE: 0 };
  for (const p of pcts) counts[bandOf(p, c) as keyof typeof counts]++;
  const dev = pcts.map((p) => p - c.targetPayoutPct);
  const n = pcts.length || 1;
  return {
    counts,
    inPreferredPct: r2((counts.PREFERRED / n) * 100),
    inAcceptablePct: r2(((counts.PREFERRED + counts.ACCEPTABLE) / n) * 100),
    deviationFromTarget: {
      meanSigned: r2(dev.reduce((s, d) => s + d, 0) / n),
      meanAbs: r2(dev.reduce((s, d) => s + Math.abs(d), 0) / n),
      rms: r2(Math.sqrt(dev.reduce((s, d) => s + d * d, 0) / n)),
    },
    outsidePreferredBand: describe(pcts.map((p) => distanceToBand(p, c.preferredBand)).filter((d) => d > 0)),
    outsideAcceptableBand: describe(pcts.map((p) => distanceToBand(p, c.acceptableBand)).filter((d) => d > 0)),
  };
}

function csv(file: string, header: string[], rows: unknown[][]): void {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  writeFileSync(file, [header, ...rows].map((r) => r.map(esc).join(",")).join("\n") + "\n");
}

export async function buildReport(
  pool: Pool,
  cfg: SimConfig,
  outDir: string,
  extra: { stats?: RunStats | null; checks?: CheckResult[] | null },
): Promise<{ summaryPath: string; summary: Record<string, unknown> }> {
  mkdirSync(outDir, { recursive: true });
  const active = await getActiveConfig(pool);
  const c = active!.config;
  const { machines: plan } = planMachines(cfg.seed, cfg.scenario, cfg.machines, cfg.days);
  const profileOf = new Map(plan.map((m) => [detUuid(cfg.seed, `machine:${m.index}`), m]));

  const { rows: ms } = await pool.query(
    `SELECT m.id, m.name, m.machine_code, COALESCE(a.cum_bet, 0)::bigint AS cum_bet, COALESCE(a.cum_won, 0)::bigint AS cum_won,
            COALESCE(a.rounds_with_bets, 0) AS rounds_with_bets, a.warmup_completed_at
       FROM machines m LEFT JOIN machine_accounts a ON a.machine_id = m.id ORDER BY m.machine_code`,
  );
  const machineRows = ms.map((m) => {
    const bet = Number(m.cum_bet), won = Number(m.cum_won);
    const pct = payoutPct(bet, won);
    const p = profileOf.get(m.id);
    return {
      id: m.id as string, name: m.name as string, code: m.machine_code as string, profile: p?.profile ?? "?", joinDay: p?.joinDay ?? 0,
      bet, won, net: bet - won, payoutPct: r2(pct), retentionPct: r2(retentionPct(bet, won)), band: bandOf(pct, c),
      roundsWithBets: Number(m.rounds_with_bets),
      warmupComplete: isWarmupComplete({ roundsWithBets: Number(m.rounds_with_bets), cumBet: bet, warmupCompletedAt: m.warmup_completed_at }, c.warmup),
      deviationFromTarget: pct === null ? null : r2(pct - c.targetPayoutPct),
      outsidePreferredBy: pct === null ? null : r2(distanceToBand(pct, c.preferredBand)),
    };
  });
  const prof = new Map(machineRows.map((m) => [m.id, m]));
  csv(path.join(outDir, "machines_cumulative.csv"),
    ["machine", "machine_code", "profile", "join_day", "cum_bet", "cum_won", "net_retained", "payout_pct", "retention_pct", "band", "rounds_with_bets", "warmup_complete", "deviation_from_target_pp", "outside_preferred_band_pp"],
    machineRows.map((m) => [m.name, m.code, m.profile, m.joinDay, m.bet, m.won, m.net, m.payoutPct, m.retentionPct, m.band, m.roundsWithBets, m.warmupComplete, m.deviationFromTarget, m.outsidePreferredBy]));

  // Daily rows from the production daily snapshot; week/month aggregate the same rows.
  const { rows: daily } = await pool.query(
    `SELECT machine_id, to_char(account_day, 'YYYY-MM-DD') AS day, day_bet, day_won, rounds_with_bets, closing_cum_bet, closing_cum_won
       FROM machine_daily_totals ORDER BY machine_id, account_day`,
  );
  const dailyPcts: number[] = [];
  const buckets: Record<Bucket, Map<string, { m: string; start: string; bet: number; won: number; rounds: number; cb: number; cw: number }>> = {
    day: new Map(), week: new Map(), month: new Map(),
  };
  for (const d of daily) {
    const bet = Number(d.day_bet), won = Number(d.day_won);
    const dp = payoutPct(bet, won);
    if (dp !== null) dailyPcts.push(dp);
    for (const b of ["day", "week", "month"] as Bucket[]) {
      const start = bucketStart(d.day, b);
      const k = `${d.machine_id}|${start}`;
      const e = buckets[b].get(k) ?? { m: d.machine_id, start, bet: 0, won: 0, rounds: 0, cb: 0, cw: 0 };
      e.bet += bet; e.won += won; e.rounds += Number(d.rounds_with_bets);
      e.cb = Number(d.closing_cum_bet); e.cw = Number(d.closing_cum_won); // rows are day-ordered: last = closing
      buckets[b].set(k, e);
    }
  }
  for (const b of ["day", "week", "month"] as Bucket[]) {
    csv(path.join(outDir, `machines_${b === "day" ? "daily" : b === "week" ? "weekly" : "monthly"}.csv`),
      ["machine", "machine_code", "profile", `${b}_start`, "bet", "won", "net_retained", "payout_pct", "retention_pct", "rounds_with_bets", "closing_cum_bet", "closing_cum_won", "closing_cum_payout_pct", "closing_band"],
      [...buckets[b].values()].map((e) => {
        const m = prof.get(e.m);
        const cp = payoutPct(e.cb, e.cw);
        return [m?.name, m?.code, m?.profile, e.start, e.bet, e.won, e.bet - e.won, r2(payoutPct(e.bet, e.won)), r2(retentionPct(e.bet, e.won)), e.rounds, e.cb, e.cw, r2(cp), bandOf(cp, c)];
      }));
  }

  // Network per simulated day: cumulative payout and share of machines in each band (convergence curve).
  const byDay = new Map<string, Map<string, { cb: number; cw: number }>>();
  for (const d of daily) {
    if (!byDay.has(d.day)) byDay.set(d.day, new Map());
  }
  const days = [...byDay.keys()].sort();
  const lastClose = new Map<string, { cb: number; cw: number }>();
  const dIdx = new Map<string, typeof daily>();
  for (const d of daily) (dIdx.get(d.day) ?? dIdx.set(d.day, []).get(d.day)!).push(d);
  const networkRows = days.map((day) => {
    for (const d of dIdx.get(day)!) lastClose.set(d.machine_id, { cb: Number(d.closing_cum_bet), cw: Number(d.closing_cum_won) });
    let cb = 0, cw = 0;
    const pcts: number[] = [];
    for (const v of lastClose.values()) {
      cb += v.cb; cw += v.cw;
      const p = payoutPct(v.cb, v.cw);
      if (p !== null) pcts.push(p);
    }
    const s = bandSummary(pcts, c);
    return [day, lastClose.size, cb, cw, r2(payoutPct(cb, cw)), s.inPreferredPct, s.inAcceptablePct, describe(pcts).median ?? null];
  });
  csv(path.join(outDir, "network_daily.csv"),
    ["day", "machines_with_bets", "network_cum_bet", "network_cum_won", "network_cum_payout_pct", "machines_in_preferred_pct", "machines_in_acceptable_pct", "median_machine_cum_payout_pct"], networkRows);

  // Rounds + target feasibility (from the production analysis stored with each result).
  const { rows: rounds } = await pool.query(
    `SELECT k.round_index, k.sim_at, to_char(k.account_day, 'YYYY-MM-DD') AS day, rr.round_id, rr.winning_number, rr.total_bet, rr.total_payout,
            rr.engine_id, jsonb_array_length(rr.inputs->'machines') AS machines,
            (rr.analysis->>'noCommonOutcomeSatisfiesAll')::boolean AS no_common,
            jsonb_array_length(rr.analysis->'feasibility'->'outcomesAllWithinAcceptable') AS acceptable_outcomes,
            (SELECT (x->>'allWithinTargetBand')::boolean FROM jsonb_array_elements(rr.candidate_costs) x WHERE (x->>'number')::int = rr.winning_number) AS chosen_all_in_band,
            (SELECT COALESCE(jsonb_agg(DISTINCT d->>'code'), '[]') FROM jsonb_array_elements(rr.analysis->'diagnostics') d) AS codes
       FROM round_results rr JOIN sim_round_clock k ON k.round_id = rr.round_id ORDER BY k.round_index`,
  );
  csv(path.join(outDir, "rounds.csv"),
    ["round_index", "sim_at", "account_day", "round_id", "winning_number", "total_bet", "total_payout", "round_payout_pct", "engine", "participating_machines", "no_common_outcome_in_preferred", "outcomes_all_within_acceptable", "chosen_outcome_all_in_preferred", "diagnostics"],
    rounds.map((r) => [r.round_index, (r.sim_at as Date).toISOString(), r.day, r.round_id, r.winning_number, r.total_bet, r.total_payout, r2(payoutPct(Number(r.total_bet), Number(r.total_payout))), r.engine_id, r.machines, r.no_common, r.acceptable_outcomes, r.chosen_all_in_band, (r.codes as string[]).join(" ")]));

  const withBets = rounds.filter((r) => Number(r.total_bet) > 0);
  const { rows: diag } = await pool.query(
    `SELECT d->>'code' AS code, count(*)::int AS occurrences, count(DISTINCT rr.round_id)::int AS rounds
       FROM round_results rr, jsonb_array_elements(rr.analysis->'diagnostics') d GROUP BY 1 ORDER BY 2 DESC`,
  );
  const cum = machineRows.filter((m) => m.payoutPct !== null);
  const warmed = cum.filter((m) => m.warmupComplete);
  const byProfile: Record<string, unknown> = {};
  for (const p of [...new Set(cum.map((m) => m.profile))]) byProfile[p] = describe(cum.filter((m) => m.profile === p).map((m) => m.payoutPct!));
  const totBet = machineRows.reduce((s, m) => s + m.bet, 0), totWon = machineRows.reduce((s, m) => s + m.won, 0);

  const summary = {
    title: "Game Zone simulation report (virtual points only)",
    disclaimer: TARGET_DISCLAIMER,
    note: "Observed results of the production engine and settlement on simulated bids. Targets and bands are references, not guarantees; nothing was tuned for this report.",
    run: cfg,
    engine: { id: c.resultEngine, configVersion: active!.version, ruleVersion: active!.ruleVersion, multiplier: c.multiplier, targetPayoutPct: c.targetPayoutPct, preferredBand: c.preferredBand, acceptableBand: c.acceptableBand, warmup: c.warmup },
    execution: extra.stats ?? null,
    totals: { machines: machineRows.length, machinesWithBets: cum.length, warmedUp: warmed.length, rounds: rounds.length, roundsWithBets: withBets.length, bet: totBet, won: totWon, retained: totBet - totWon, networkPayoutPct: r2(payoutPct(totBet, totWon)), networkRetentionPct: r2(retentionPct(totBet, totWon)) },
    cumulativePayoutByMachine: {
      all: { ...describe(cum.map((m) => m.payoutPct!)), ...bandSummary(cum.map((m) => m.payoutPct!), c), histogram: histogram(cum.map((m) => m.payoutPct!)) },
      warmedUpOnly: { ...describe(warmed.map((m) => m.payoutPct!)), ...bandSummary(warmed.map((m) => m.payoutPct!), c) },
      byProfile,
    },
    dailyPayoutByMachineDay: { ...describe(dailyPcts), ...bandSummary(dailyPcts, c), histogram: histogram(dailyPcts) },
    roundPayout: describe(withBets.map((r) => payoutPct(Number(r.total_bet), Number(r.total_payout))!)),
    targetFeasibility: {
      roundsWithBets: withBets.length,
      roundsWithNoCommonOutcomeInPreferredBand: withBets.filter((r) => r.no_common).length,
      roundsWithNoOutcomeKeepingAllMachinesAcceptable: withBets.filter((r) => Number(r.acceptable_outcomes) === 0).length,
      roundsWhereChosenOutcomeKeptAllInPreferred: withBets.filter((r) => r.chosen_all_in_band).length,
      machinesNeverReachingPreferredBand: cum.filter((m) => m.band !== "PREFERRED").length,
      diagnostics: diag,
    },
    checks: extra.checks ? { passed: extra.checks.every((x) => x.violations === 0), results: extra.checks } : null,
    files: ["summary.json", "machines_cumulative.csv", "machines_daily.csv", "machines_weekly.csv", "machines_monthly.csv", "network_daily.csv", "rounds.csv"],
  };
  const summaryPath = path.join(outDir, "summary.json");
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
  return { summaryPath, summary };
}
