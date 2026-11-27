import type { PayoutConfig } from "../config/defaults.js";
import type { Pool, PoolClient } from "../db/pool.js";
import { bandOf, totals, warmupStatus, type PayoutBand, type Totals, type WarmupStatus } from "./metrics.js";

// Read-only reporting. Cumulative figures come from machine_accounts (never reset);
// period figures come from machine_daily_totals and its weekly/monthly views.
// Reports never feed back into accounting.

export interface MachineCumulative {
  machineId: string;
  name: string;
  operatorId: string;
  cumulative: Totals;
  band: PayoutBand;
  roundsWithBets: number;
  warmup: WarmupStatus;
  lastRoundId: string | null;
}

export async function machineCumulatives(
  db: Pool | PoolClient,
  config: PayoutConfig,
  scope: { operatorId?: string | null; machineId?: string } = {},
): Promise<MachineCumulative[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (scope.operatorId) where.push(`m.operator_id = $${params.push(scope.operatorId)}`);
  if (scope.machineId) where.push(`m.id = $${params.push(scope.machineId)}`);
  const { rows } = await db.query(
    `SELECT m.id, m.name, m.operator_id,
            COALESCE(a.cum_bet, 0) AS cum_bet, COALESCE(a.cum_won, 0) AS cum_won,
            COALESCE(a.rounds_with_bets, 0) AS rounds_with_bets, a.warmup_completed_at, a.last_round_id
       FROM machines m LEFT JOIN machine_accounts a ON a.machine_id = m.id
      ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY m.name`,
    params,
  );
  return rows.map((r) => {
    const t = totals(r.cum_bet, r.cum_won);
    return {
      machineId: r.id,
      name: r.name,
      operatorId: r.operator_id,
      cumulative: t,
      band: bandOf(t.payoutPct, config),
      roundsWithBets: r.rounds_with_bets,
      warmup: warmupStatus({ roundsWithBets: r.rounds_with_bets, cumBet: r.cum_bet, warmupCompletedAt: r.warmup_completed_at }, config.warmup),
      lastRoundId: r.last_round_id,
    };
  });
}

/** Network (all machines in scope): volume-weighted payout and the unweighted mean of machine payouts. */
export function networkSummary(machines: MachineCumulative[], config: PayoutConfig) {
  const bet = machines.reduce((s, m) => s + m.cumulative.bet, 0);
  const won = machines.reduce((s, m) => s + m.cumulative.won, 0);
  const withData = machines.filter((m) => m.cumulative.payoutPct !== null);
  const mean = withData.length ? withData.reduce((s, m) => s + (m.cumulative.payoutPct as number), 0) / withData.length : null;
  const t = totals(bet, won);
  const count = (b: PayoutBand) => machines.filter((m) => m.band === b).length;
  return {
    weighted: t,
    weightedBand: bandOf(t.payoutPct, config),
    meanMachinePayoutPct: mean,
    machines: machines.length,
    inWarmup: machines.filter((m) => m.warmup.active).length,
    bands: { PREFERRED: count("PREFERRED"), ACCEPTABLE: count("ACCEPTABLE"), OUTSIDE: count("OUTSIDE"), NO_DATA: count("NO_DATA") },
    targetPayoutPct: config.targetPayoutPct,
    targetsAreGuarantees: false as const,
  };
}

export type Period = "day" | "week" | "month";

/** Period rows with opening/closing cumulative balances (carry-forward visible). */
export async function machinePeriods(
  db: Pool | PoolClient,
  machineId: string,
  period: Period,
  from: string,
  to: string,
) {
  const sql =
    period === "day"
      ? `SELECT account_day AS period_start, opening_cum_bet, opening_cum_won, day_bet AS period_bet, day_won AS period_won,
                rounds_with_bets, closing_cum_bet, closing_cum_won
           FROM machine_daily_totals WHERE machine_id = $1 AND account_day BETWEEN $2 AND $3 ORDER BY account_day`
      : `SELECT * FROM ${period === "week" ? "machine_weekly_totals" : "machine_monthly_totals"}
          WHERE machine_id = $1 AND period_start BETWEEN date_trunc('${period}', $2::date) AND $3 ORDER BY period_start`;
  const { rows } = await db.query(sql, [machineId, from, to]);
  return rows.map((r) => ({
    periodStart: String(r.period_start), // DATE parsed as 'YYYY-MM-DD' (pool.ts), no timezone shift
    period: totals(r.period_bet, r.period_won),
    roundsWithBets: r.rounds_with_bets,
    opening: totals(r.opening_cum_bet, r.opening_cum_won),
    closing: totals(r.closing_cum_bet, r.closing_cum_won),
  }));
}
