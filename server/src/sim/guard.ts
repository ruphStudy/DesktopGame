import { createPool, type Pool } from "../db/pool.js";
import { runMigrations } from "../db/migrate.js";
import { ensureDefaultConfig } from "../config/service.js";
import { assertSimulationDatabaseSafe } from "../db/safety.js";
import type { Env } from "../env.js";

// Production-access prevention for the simulator (on top of assertSimulationDatabaseSafe):
// 1. APP_ENV must not be production; SIM_DATABASE_URL must be set, differ from DATABASE_URL and contain "sim".
// 2. The connected database must itself report a name containing "sim" and equal to SIM_DATABASE_URL's.
// 3. The database may only contain simulation machines (machine codes prefixed SIM_MACHINE_PREFIX)
//    and no dashboard users or license records; anything else is treated as real data and refused.
// 4. Reset truncates only after all of the above pass. The simulator never reads DATABASE_URL.

export const SIM_MACHINE_PREFIX = "5151";

export async function openSimulationDb(env: Env, opts: { reset?: boolean; migrate?: boolean } = {}): Promise<Pool> {
  const url = assertSimulationDatabaseSafe(env);
  const expected = new URL(url).pathname.replace(/^\//, "").toLowerCase();
  const pool = createPool(url, 12);
  try {
    const { rows } = await pool.query("SELECT current_database() AS db");
    const actual = String(rows[0].db).toLowerCase();
    if (actual !== expected || !actual.includes("sim")) throw new Error(`connected database "${actual}" is not the simulation database`);
    if (opts.migrate !== false) {
      await runMigrations(pool, () => undefined);
    }
    const { rows: foreign } = await pool.query(
      `SELECT (SELECT count(*)::int FROM machines WHERE machine_code NOT LIKE '${SIM_MACHINE_PREFIX}%') AS machines,
              (SELECT count(*)::int FROM dashboard_users) AS users,
              (SELECT count(*)::int FROM licenses) AS licenses`,
    );
    const f = foreign[0];
    if (f.machines || f.users || f.licenses) {
      throw new Error(`simulation database contains non-simulation data (machines=${f.machines}, users=${f.users}, licenses=${f.licenses}); refusing`);
    }
    if (opts.reset) await resetSimulationData(pool);
    await ensureDefaultConfig(pool); // production defaults (same as `npm run migrate:sim`); re-seeded after reset
    return pool;
  } catch (err) {
    await pool.end();
    throw err;
  }
}

/** Empties simulation data. Config/rule versions and migrations are kept. Guarded by openSimulationDb. */
async function resetSimulationData(pool: Pool): Promise<void> {
  await pool.query(`DROP TABLE IF EXISTS sim_round_clock, sim_runs`);
  await pool.query(
    `TRUNCATE audit_log, client_requests, wallet_transactions, round_results, round_seeds, round_bid_totals, bids,
              machine_daily_totals, machine_ledger, machine_accounts, rounds, player_sessions, wallet_accounts, players,
              machine_activation_codes, licenses, legacy_license_orders, machines RESTART IDENTITY`,
  );
  await pool.query("DELETE FROM operators"); // no CASCADE: payout/rule versions (incl. ones published with --sim) are kept
}

export async function ensureSimTables(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sim_runs (
      id TEXT PRIMARY KEY, config JSONB NOT NULL, started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      finished_at TIMESTAMPTZ, next_round INTEGER NOT NULL DEFAULT 0, stats JSONB NOT NULL DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS sim_round_clock (
      round_id UUID PRIMARY KEY REFERENCES rounds(id), run_id TEXT NOT NULL REFERENCES sim_runs(id),
      round_index INTEGER NOT NULL, sim_at TIMESTAMPTZ NOT NULL, account_day DATE NOT NULL,
      UNIQUE (run_id, round_index));`);
}
