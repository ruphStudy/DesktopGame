import type { PoolClient } from "../db/pool.js";
import { isWarmupComplete, type WarmupThresholds } from "./metrics.js";

// Machine-wise accounting. Keyed by machine only: never reads or writes player
// wallets (architecture §6.4). Called by settlement (Sprint 3+) inside the
// round's settlement transaction.

export interface MachineAccount {
  machineId: string;
  cumBet: number;
  cumWon: number;
  roundsWithBets: number;
  warmupCompletedAt: Date | null;
}

export interface MachineRoundEntry {
  machineId: string;
  roundId: string;
  accountDay: string; // from accountDayOf()
  bet: number;
  won: number;
}

/** Locks and returns the machine's cumulative account, creating it at zero if missing. */
export async function lockMachineAccount(tx: PoolClient, machineId: string): Promise<MachineAccount> {
  await tx.query("INSERT INTO machine_accounts (machine_id) VALUES ($1) ON CONFLICT (machine_id) DO NOTHING", [machineId]);
  const { rows } = await tx.query(
    `SELECT machine_id, cum_bet, cum_won, rounds_with_bets, warmup_completed_at
       FROM machine_accounts WHERE machine_id = $1 FOR UPDATE`,
    [machineId],
  );
  const r = rows[0];
  return {
    machineId: r.machine_id,
    cumBet: r.cum_bet,
    cumWon: r.cum_won,
    roundsWithBets: r.rounds_with_bets,
    warmupCompletedAt: r.warmup_completed_at,
  };
}

/**
 * Records one machine's totals for one round: appends the ledger row, advances
 * cumulative totals and updates the daily snapshot. A new day's row opens at the
 * previous cumulative closing (carry-forward). Must run inside a transaction.
 * Idempotent per (machine, round) via the ledger's unique constraint.
 */
export async function recordMachineRound(
  tx: PoolClient,
  entry: MachineRoundEntry,
  warmup: WarmupThresholds,
): Promise<MachineAccount> {
  if (!Number.isInteger(entry.bet) || !Number.isInteger(entry.won) || entry.bet < 0 || entry.won < 0) {
    throw new Error("bet and won must be non-negative integers");
  }
  const acct = await lockMachineAccount(tx, entry.machineId);
  const counted = entry.bet > 0 ? 1 : 0;
  const cumBet = acct.cumBet + entry.bet;
  const cumWon = acct.cumWon + entry.won;
  const roundsWithBets = acct.roundsWithBets + counted;

  await tx.query(
    `INSERT INTO machine_ledger (machine_id, round_id, account_day, bet, won, cum_bet_after, cum_won_after)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [entry.machineId, entry.roundId, entry.accountDay, entry.bet, entry.won, cumBet, cumWon],
  );

  await tx.query(
    `INSERT INTO machine_daily_totals
       (machine_id, account_day, opening_cum_bet, opening_cum_won, day_bet, day_won, rounds_with_bets, closing_cum_bet, closing_cum_won)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (machine_id, account_day) DO UPDATE SET
       day_bet = machine_daily_totals.day_bet + EXCLUDED.day_bet,
       day_won = machine_daily_totals.day_won + EXCLUDED.day_won,
       rounds_with_bets = machine_daily_totals.rounds_with_bets + EXCLUDED.rounds_with_bets,
       closing_cum_bet = machine_daily_totals.closing_cum_bet + EXCLUDED.day_bet,
       closing_cum_won = machine_daily_totals.closing_cum_won + EXCLUDED.day_won,
       updated_at = now()`,
    [entry.machineId, entry.accountDay, acct.cumBet, acct.cumWon, entry.bet, entry.won, counted, cumBet, cumWon],
  );

  // Set once; never cleared, so warm-up does not restart (daily, after inactivity or reconnect).
  const warmupDone =
    acct.warmupCompletedAt === null && isWarmupComplete({ roundsWithBets, cumBet, warmupCompletedAt: null }, warmup);
  await tx.query(
    `UPDATE machine_accounts
        SET cum_bet = $2, cum_won = $3, rounds_with_bets = $4, last_round_id = $5,
            warmup_completed_at = CASE WHEN $6::boolean THEN now() ELSE warmup_completed_at END,
            updated_at = now()
      WHERE machine_id = $1`,
    [entry.machineId, cumBet, cumWon, roundsWithBets, entry.roundId, warmupDone],
  );

  return {
    machineId: entry.machineId,
    cumBet,
    cumWon,
    roundsWithBets,
    warmupCompletedAt: warmupDone ? new Date() : acct.warmupCompletedAt,
  };
}
