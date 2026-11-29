import type { Pool } from "../db/pool.js";
import { parsePayoutConfig } from "../config/schema.js";
import { hashInput, type AnalysisInput } from "../engine/analysis.js";
import { verifyResult } from "../engine/result.js";
import { strategyParams } from "../rounds/settlement.js";

// Post-run consistency checks + audit replay (Sprint 10). Read-only. Each check reports the
// number of violating rows (0 = pass) and up to 5 examples.

export interface CheckResult {
  name: string;
  violations: number;
  examples: unknown[];
}

const SQL_CHECKS: { name: string; sql: string }[] = [
  {
    name: "wallet balance = sum of its transactions",
    sql: `SELECT a.player_id, a.balance, COALESCE(SUM(t.amount), 0) AS sum FROM wallet_accounts a
            LEFT JOIN wallet_transactions t ON t.player_id = a.player_id GROUP BY a.player_id, a.balance
          HAVING a.balance <> COALESCE(SUM(t.amount), 0)`,
  },
  {
    name: "wallet balance = latest balance_after",
    sql: `SELECT a.player_id FROM wallet_accounts a
            JOIN LATERAL (SELECT balance_after FROM wallet_transactions t WHERE t.player_id = a.player_id ORDER BY id DESC LIMIT 1) l ON true
           WHERE l.balance_after <> a.balance`,
  },
  {
    name: "wallet running balance chain",
    sql: `SELECT id FROM (SELECT id, balance_after, amount, LAG(balance_after, 1, 0::bigint) OVER (PARTITION BY player_id ORDER BY id) AS prev
            FROM wallet_transactions) x WHERE prev + amount <> balance_after`,
  },
  {
    name: "every bid debited exactly once for its points",
    sql: `SELECT b.id FROM bids b LEFT JOIN wallet_transactions t ON t.bid_id = b.id AND t.type = 'BET_DEBIT'
           GROUP BY b.id, b.points HAVING count(t.id) <> 1 OR COALESCE(SUM(t.amount), 0) <> -b.points`,
  },
  {
    name: "won bids credited exactly multiplier × points; lost bids not credited",
    sql: `SELECT b.id FROM bids b
            JOIN round_results rr ON rr.round_id = b.round_id JOIN payout_config c ON c.version = rr.config_version
            LEFT JOIN wallet_transactions t ON t.bid_id = b.id AND t.type = 'WIN_CREDIT'
           GROUP BY b.id, b.status, b.points, b.winning_points, c.config
          HAVING (b.status = 'WON' AND (count(t.id) <> 1 OR SUM(t.amount) <> b.points * (c.config->>'multiplier')::int OR b.winning_points <> b.points * (c.config->>'multiplier')::int))
              OR (b.status = 'LOST' AND (count(t.id) <> 0 OR b.winning_points <> 0))`,
  },
  {
    name: "won bids are exactly the bids on the winning number",
    sql: `SELECT b.id FROM bids b JOIN rounds r ON r.id = b.round_id
           WHERE r.phase = 'SETTLED' AND b.status <> 'CANCELLED'
             AND ((b.number = r.winning_number) <> (b.status = 'WON'))`,
  },
  {
    name: "no unsettled bids in settled rounds",
    sql: `SELECT b.id FROM bids b JOIN rounds r ON r.id = b.round_id WHERE r.phase = 'SETTLED' AND b.status = 'ACTIVE'`,
  },
  {
    name: "round result totals = bids and credits",
    sql: `SELECT rr.round_id FROM round_results rr
            LEFT JOIN (SELECT round_id, SUM(points) AS bet, SUM(winning_points) AS won, count(*) FILTER (WHERE status = 'WON') AS w
                         FROM bids WHERE status IN ('WON', 'LOST') GROUP BY round_id) b ON b.round_id = rr.round_id
            LEFT JOIN (SELECT round_id, SUM(amount) AS credit FROM wallet_transactions WHERE type = 'WIN_CREDIT' GROUP BY round_id) c ON c.round_id = rr.round_id
           WHERE rr.total_bet <> COALESCE(b.bet, 0) OR rr.total_payout <> COALESCE(b.won, 0)
              OR rr.total_payout <> COALESCE(c.credit, 0) OR rr.winning_bids <> COALESCE(b.w, 0)`,
  },
  {
    name: "every settled round has a result with the round's number",
    sql: `SELECT r.id FROM rounds r LEFT JOIN round_results rr ON rr.round_id = r.id
           WHERE r.phase = 'SETTLED' AND (rr.round_id IS NULL OR rr.winning_number <> r.winning_number)`,
  },
  {
    name: "machine ledger row = machine's bids in the round",
    sql: `SELECT l.machine_id, l.round_id FROM machine_ledger l
            LEFT JOIN (SELECT machine_id, round_id, SUM(points) AS bet, SUM(winning_points) AS won FROM bids
                        WHERE status IN ('WON', 'LOST') GROUP BY machine_id, round_id) b USING (machine_id, round_id)
           WHERE l.bet <> COALESCE(b.bet, 0) OR l.won <> COALESCE(b.won, 0)`,
  },
  {
    name: "every machine with bids in a settled round has a ledger row",
    sql: `SELECT b.machine_id, b.round_id FROM bids b LEFT JOIN machine_ledger l USING (machine_id, round_id)
           WHERE b.status IN ('WON', 'LOST') AND l.id IS NULL GROUP BY b.machine_id, b.round_id`,
  },
  {
    name: "ledger cumulative chain (carry-forward per machine)",
    sql: `SELECT id FROM (SELECT id, bet, won, cum_bet_after, cum_won_after,
                 LAG(cum_bet_after, 1, 0::bigint) OVER w AS pb, LAG(cum_won_after, 1, 0::bigint) OVER w AS pw
            FROM machine_ledger WINDOW w AS (PARTITION BY machine_id ORDER BY id)) x
           WHERE pb + bet <> cum_bet_after OR pw + won <> cum_won_after`,
  },
  {
    name: "machine account cumulative = sum of ledger",
    sql: `SELECT a.machine_id FROM machine_accounts a
            LEFT JOIN (SELECT machine_id, SUM(bet) AS bet, SUM(won) AS won, count(*) FILTER (WHERE bet > 0) AS n FROM machine_ledger GROUP BY machine_id) l USING (machine_id)
           WHERE a.cum_bet <> COALESCE(l.bet, 0) OR a.cum_won <> COALESCE(l.won, 0) OR a.rounds_with_bets <> COALESCE(l.n, 0)`,
  },
  {
    name: "daily totals = ledger per accounting day",
    sql: `SELECT d.machine_id, d.account_day FROM machine_daily_totals d
            FULL JOIN (SELECT machine_id, account_day, SUM(bet) AS bet, SUM(won) AS won FROM machine_ledger GROUP BY 1, 2) l USING (machine_id, account_day)
           WHERE COALESCE(d.day_bet, -1) <> COALESCE(l.bet, -1) OR COALESCE(d.day_won, -1) <> COALESCE(l.won, -1)`,
  },
  {
    name: "daily opening = previous day's closing (carry-forward across days and months)",
    sql: `SELECT machine_id, account_day FROM (SELECT machine_id, account_day, opening_cum_bet, opening_cum_won,
                 LAG(closing_cum_bet, 1, 0::bigint) OVER w AS pb, LAG(closing_cum_won, 1, 0::bigint) OVER w AS pw
            FROM machine_daily_totals WINDOW w AS (PARTITION BY machine_id ORDER BY account_day)) x
           WHERE opening_cum_bet <> pb OR opening_cum_won <> pw`,
  },
  {
    name: "ledger accounting day = simulated clock day",
    sql: `SELECT l.id FROM machine_ledger l JOIN sim_round_clock c ON c.round_id = l.round_id WHERE l.account_day <> c.account_day`,
  },
  {
    name: "round bid totals = active/settled bids",
    sql: `SELECT t.round_id, t.machine_id, t.number FROM round_bid_totals t
            LEFT JOIN (SELECT round_id, machine_id, number, SUM(points) AS p FROM bids WHERE status <> 'CANCELLED' GROUP BY 1, 2, 3) b USING (round_id, machine_id, number)
           WHERE t.total_points <> COALESCE(b.p, 0)`,
  },
  {
    name: "points conserved (grants + refunds = balances + machine retention + open/cancelled bids)",
    sql: `SELECT 1 FROM (SELECT
              (SELECT COALESCE(SUM(amount), 0) FROM wallet_transactions WHERE type IN ('GRANT', 'ADJUST', 'REVERSAL')) AS credits_in,
              (SELECT COALESCE(SUM(balance), 0) FROM wallet_accounts) AS balances,
              (SELECT COALESCE(SUM(cum_bet - cum_won), 0) FROM machine_accounts) AS retained,
              (SELECT COALESCE(SUM(points), 0) FROM bids WHERE status = 'ACTIVE') AS open_bids,
              (SELECT COALESCE(SUM(points), 0) FROM bids WHERE status = 'CANCELLED') AS cancelled) x
           WHERE credits_in <> balances + retained + open_bids + cancelled`,
  },
];

export async function runConsistencyChecks(pool: Pool): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const c of SQL_CHECKS) {
    const { rows } = await pool.query(`SELECT * FROM (${c.sql}) q LIMIT 1000`);
    out.push({ name: c.name, violations: rows.length, examples: rows.slice(0, 5) });
  }
  out.push(await auditReplay(pool));
  return out;
}

/**
 * Audit replay: for every settled round, recompute the result from the revealed seed and the
 * stored machine-keyed input with the production engine, check the seed commitment and the
 * input hash, and check the stored input's cumulative totals against the ledger before the round.
 */
export async function auditReplay(pool: Pool): Promise<CheckResult> {
  const examples: unknown[] = [];
  let violations = 0;
  let checked = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const { rows } = await pool.query(
      `SELECT rr.round_id, rr.winning_number, rr.seed, rr.seed_commitment, rr.engine_id, rr.inputs, rr.input_hash, c.config
         FROM round_results rr JOIN payout_config c ON c.version = rr.config_version
        WHERE rr.round_id > $1 ORDER BY rr.round_id LIMIT 500`,
      [after],
    );
    if (!rows.length) break;
    after = rows[rows.length - 1].round_id;
    const ids = rows.map((r) => r.round_id);
    const { rows: prior } = await pool.query(
      `SELECT round_id, machine_id, cum_bet_after - bet AS cb, cum_won_after - won AS cw FROM machine_ledger WHERE round_id = ANY($1::uuid[])`,
      [ids],
    );
    const before = new Map(prior.map((p) => [`${p.round_id}:${p.machine_id}`, p]));
    for (const r of rows) {
      checked++;
      const cfg = parsePayoutConfig(r.config);
      const input = r.inputs as AnalysisInput;
      const v = verifyResult({
        engineId: r.engine_id, roundId: r.round_id, seed: r.seed, commitment: r.seed_commitment, numbers: cfg.numbers,
        winningNumber: r.winning_number, analysisInput: input, strategy: strategyParams(cfg),
      });
      const hashOk = hashInput(input) === r.input_hash;
      const cumOk = input.machines.every((m) => {
        const p = before.get(`${r.round_id}:${m.machineId}`);
        return !p || (Number(p.cb) === m.cumBet && Number(p.cw) === m.cumWon);
      });
      if (!v.numberOk || v.commitmentOk === false || !hashOk || !cumOk) {
        violations++;
        if (examples.length < 5) examples.push({ roundId: r.round_id, numberOk: v.numberOk, commitmentOk: v.commitmentOk, hashOk, cumOk });
      }
    }
  }
  return { name: `audit replay: result, seed commitment, input hash, input cumulatives (${checked} rounds)`, violations, examples };
}
