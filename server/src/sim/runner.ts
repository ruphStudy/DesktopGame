import { accountDayOf } from "../accounting/accountDay.js";
import { sha256 } from "../auth/crypto.js";
import { placeBid, type BidContext } from "../bids/service.js";
import type { PayoutConfig } from "../config/defaults.js";
import { getActiveConfig } from "../config/service.js";
import type { Pool } from "../db/pool.js";
import { withTransaction } from "../db/tx.js";
import { seedCommitment } from "../engine/result.js";
import { getConfigVersion, getLiveRound } from "../rounds/repo.js";
import { createSettlementResolution } from "../rounds/settlement.js";
import { postWalletTransaction } from "../wallet/wallet.js";
import { SIM_MACHINE_PREFIX, ensureSimTables } from "./guard.js";
import { Rng, detUuid, roundSeed } from "./rng.js";
import { machineActiveOnDay, planMachines, playerBids, type MachinePlan, type Scenario } from "./scenarios.js";

// Accelerated simulation driver (Sprint 10). It plays the role of the round scheduler with a
// simulated clock, but every bid, result and settlement goes through production code:
//   bids/service.placeBid → createSettlementResolution().resolve (engine + wallet + ledger + daily totals).
// Simulated time only decides the accounting day and machine behaviour; DB timestamps stay real.
// Nothing here chooses or adjusts results.

export interface SimConfig {
  runId: string;
  seed: string;
  scenario: Scenario;
  machines: number;
  days: number;
  roundSeconds: number;
  playersPerMachine: number;
  startDate: string; // YYYY-MM-DD, simulated day 0 (00:00 UTC)
  startingBalance: number;
  concurrency: number;
  maxRounds: number | null; // cap for smoke runs
  accountingTz: string;
}

export interface RunStats {
  roundsSettled: number;
  bidsPlaced: number;
  bidPoints: number;
  rejections: Record<string, number>;
  topUps: number;
  topUpPoints: number;
  reconnectResends: number;
  reconnectMismatches: number;
  restartsSimulated: number;
  restartMismatches: number;
  machinesJoined: number;
  elapsedMs: number;
}

const machineId = (cfg: SimConfig, i: number) => detUuid(cfg.seed, `machine:${i}`);
const playerId = (cfg: SimConfig, m: number, p: number) => detUuid(cfg.seed, `player:${m}:${p}`);
const sessionId = (cfg: SimConfig, m: number, block: number) => detUuid(cfg.seed, `session:${m}:${block}`);
/** A terminal seats one player at a time (one active session per machine); seats rotate about hourly. */
const seatBlock = (cfg: SimConfig, i: number) => Math.floor(i / Math.max(1, Math.round(3600 / cfg.roundSeconds)));
const seatedPlayer = (cfg: SimConfig, m: number, block: number) => new Rng(cfg.seed, `seat:${m}:${block}`).int(0, cfg.playersPerMachine - 1);

async function ensureSeat(pool: Pool, cfg: SimConfig, m: number, block: number): Promise<{ player: number; session: string }> {
  const player = seatedPlayer(cfg, m, block);
  const session = sessionId(cfg, m, block);
  const mid = machineId(cfg, m);
  await withTransaction(pool, async (tx) => {
    const { rows } = await tx.query("SELECT id FROM player_sessions WHERE machine_id = $1 AND ended_at IS NULL FOR UPDATE", [mid]);
    if (rows[0]?.id === session) return;
    if (rows[0]) await tx.query("UPDATE player_sessions SET ended_at = now(), end_reason = 'REPLACED' WHERE id = $1", [rows[0].id]);
    const pid = playerId(cfg, m, player);
    await tx.query("UPDATE player_sessions SET ended_at = now(), end_reason = 'LOGGED_IN_ELSEWHERE' WHERE player_id = $1 AND ended_at IS NULL", [pid]);
    await tx.query("INSERT INTO player_sessions (id, player_id, machine_id, token_hash) VALUES ($1, $2, $3, $4)", [
      session, pid, mid, sha256(`sim-session|${cfg.seed}|${m}|${block}`),
    ]);
  });
  return { player, session };
}
const operatorId = (cfg: SimConfig) => detUuid(cfg.seed, "operator");
const DAY_S = 86400;

async function pool_map<T>(items: T[], limit: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

async function createMachine(pool: Pool, cfg: SimConfig, m: MachinePlan, pinHash: string, stats: RunStats): Promise<void> {
  const id = machineId(cfg, m.index);
  const code = SIM_MACHINE_PREFIX + m.index.toString(16).toUpperCase().padStart(8, "0");
  await withTransaction(pool, async (tx) => {
    const { rowCount } = await tx.query(
      `INSERT INTO machines (id, machine_code, name, operator_id, status, terminal_secret_hash, activated_at)
       VALUES ($1, $2, $3, $4, 'ACTIVE', $5, now()) ON CONFLICT (id) DO NOTHING`,
      [id, code, `SIM-${String(m.index + 1).padStart(3, "0")} ${m.profile}${m.joinDay ? ` (day ${m.joinDay})` : ""}`, operatorId(cfg), sha256(`sim-secret|${cfg.seed}|${m.index}`)],
    );
    if (!rowCount) return;
    stats.machinesJoined++;
    for (let p = 0; p < cfg.playersPerMachine; p++) {
      const pid = playerId(cfg, m.index, p);
      await tx.query("INSERT INTO players (id, player_code, display_name, operator_id, pin_hash) VALUES ($1, $2, $3, $4, $5)", [
        pid, `SIM${m.index}P${p}`, `Sim player ${m.index}.${p}`, operatorId(cfg), pinHash,
      ]);
      await postWalletTransaction(tx, { playerId: pid, type: "GRANT", amount: cfg.startingBalance, idempotencyKey: `sim:grant:${pid}:0`, note: "simulation starting points (virtual)" });
    }
  });
}

async function setup(pool: Pool, cfg: SimConfig, resume: boolean): Promise<void> {
  await ensureSimTables(pool);
  const { rows } = await pool.query("SELECT id, config FROM sim_runs");
  if (resume) {
    if (!rows[0]) throw new Error("nothing to resume");
    return;
  }
  if (rows[0]) throw new Error(`simulation database already holds run "${rows[0].id}"; use --reset (new run) or --resume`);
  await pool.query("INSERT INTO operators (id, name) VALUES ($1, 'Simulation operator')", [operatorId(cfg)]);
  await pool.query("INSERT INTO sim_runs (id, config) VALUES ($1, $2)", [cfg.runId, JSON.stringify(cfg)]);
}

export async function loadRunConfig(pool: Pool): Promise<SimConfig | null> {
  await ensureSimTables(pool);
  const { rows } = await pool.query("SELECT config FROM sim_runs LIMIT 1");
  return rows[0] ? (rows[0].config as SimConfig) : null;
}

/** Plays the scheduler transitions for one round using production settlement. */
async function settleRound(
  pool: Pool,
  resolution: ReturnType<typeof createSettlementResolution>,
  roundId: string,
  crashFirst: boolean,
  stats: RunStats,
): Promise<number> {
  await pool.query("UPDATE rounds SET phase = 'LOCKED' WHERE id = $1 AND phase = 'OPEN'", [roundId]);
  await pool.query("UPDATE rounds SET phase = 'RESOLVING' WHERE id = $1 AND phase = 'LOCKED'", [roundId]);

  let crashNumber: number | null = null;
  if (crashFirst) {
    // Server restart during settlement: the transaction never commits.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const live = await getLiveRound(client, true);
      if (live?.id === roundId && live.phase === "RESOLVING") {
        crashNumber = (await resolution.resolve(client, live, await getConfigVersion(client, live.configVersion)))?.winningNumber ?? null;
      }
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
    stats.restartsSimulated++;
    const { rowCount } = await pool.query("SELECT 1 FROM round_results WHERE round_id = $1", [roundId]);
    if (rowCount) stats.restartMismatches++; // a rolled-back attempt must leave nothing behind
  }

  const winning = await withTransaction(pool, async (tx) => {
    const live = await getLiveRound(tx, true);
    if (!live || live.id !== roundId) throw new Error(`round ${roundId} is not the live round`);
    if (live.phase === "SPINNING") return live.winningNumber!;
    const cfg = await getConfigVersion(tx, live.configVersion);
    const outcome = await resolution.resolve(tx, live, cfg);
    if (!outcome) throw new Error("settlement returned no outcome");
    const { min, max } = cfg.timing.spinDurationMs;
    const duration = Math.min(max, Math.max(min, Math.round(outcome.spinDurationMs)));
    await tx.query(
      `UPDATE rounds SET phase = 'SPINNING', winning_number = $2, resolved_at = now(),
              spin_start_at = now(), spin_ends_at = now() + make_interval(secs => $3::float8 / 1000)
        WHERE id = $1 AND phase = 'RESOLVING'`,
      [roundId, outcome.winningNumber, duration],
    );
    return outcome.winningNumber;
  });
  await pool.query("UPDATE rounds SET phase = 'SETTLED', settled_at = GREATEST(now(), spin_ends_at) WHERE id = $1 AND phase = 'SPINNING'", [roundId]);
  if (crashNumber !== null && crashNumber !== winning) stats.restartMismatches++; // same seed + inputs ⇒ same result
  stats.roundsSettled++;
  return winning;
}

export async function runSimulation(pool: Pool, cfg: SimConfig, opts: { resume: boolean; log: (m: string) => void }): Promise<RunStats> {
  const t0 = Date.now();
  const stats: RunStats = {
    roundsSettled: 0, bidsPlaced: 0, bidPoints: 0, rejections: {}, topUps: 0, topUpPoints: 0,
    reconnectResends: 0, reconnectMismatches: 0, restartsSimulated: 0, restartMismatches: 0, machinesJoined: 0, elapsedMs: 0,
  };
  await setup(pool, cfg, opts.resume);
  const active = await getActiveConfig(pool);
  if (!active) throw new Error("no active payout config in the simulation database");
  const gameCfg: PayoutConfig = active.config;
  const { machines, events } = planMachines(cfg.seed, cfg.scenario, cfg.machines, cfg.days);
  const pinHash = sha256("sim-player-pin-not-used-for-login");
  let simAt = 0;
  const resolution = createSettlementResolution({ accountingTz: cfg.accountingTz, now: () => new Date(simAt) });
  const startMs = Date.parse(`${cfg.startDate}T00:00:00Z`);
  const totalRounds = Math.floor((cfg.days * DAY_S) / cfg.roundSeconds);
  const lastRound = cfg.maxRounds ? Math.min(totalRounds, cfg.maxRounds) : totalRounds;

  // Resume after an interrupted run: finish the live round (its bids are already placed), then continue.
  const { rows: progress } = await pool.query("SELECT next_round FROM sim_runs WHERE id = $1", [cfg.runId]);
  let start = progress[0]?.next_round ?? 0;
  const live = await getLiveRound(pool);
  if (live) {
    const { rows } = await pool.query("SELECT round_index, sim_at FROM sim_round_clock WHERE round_id = $1", [live.id]);
    if (!rows[0]) throw new Error("live round is not part of this simulation run");
    simAt = (rows[0].sim_at as Date).getTime();
    await settleRound(pool, resolution, live.id, false, stats);
    start = rows[0].round_index + 1;
    opts.log(`resumed: settled interrupted round #${rows[0].round_index}`);
  }

  const created = new Set<number>(
    (await pool.query("SELECT id FROM machines")).rows.map((r) => machines.findIndex((m) => machineId(cfg, m.index) === r.id)),
  );
  let nextLog = start;
  for (let i = start; i < lastRound; i++) {
    simAt = startMs + i * cfg.roundSeconds * 1000;
    const day = Math.floor((i * cfg.roundSeconds) / DAY_S);
    for (const m of machines) {
      if (!created.has(m.index) && day >= m.joinDay) {
        await createMachine(pool, cfg, m, pinHash, stats);
        created.add(m.index);
      }
    }

    const roundId = detUuid(cfg.seed, `round:${i}`);
    const seed = roundSeed(cfg.seed, i);
    await withTransaction(pool, async (tx) => {
      await tx.query(
        `INSERT INTO rounds (id, phase, config_version, rule_version, opens_at, locks_at, resolves_at, seed_commitment)
         VALUES ($1, 'OPEN', $2, $3, now(), now() + interval '1 day', now() + interval '1 day' + make_interval(secs => $4::float8 / 1000), $5)`,
        [roundId, active.version, active.ruleVersion, gameCfg.timing.lockMs, seedCommitment(seed)],
      );
      await tx.query("INSERT INTO round_seeds (round_id, server_seed) VALUES ($1, $2)", [roundId, seed]);
      await tx.query("INSERT INTO sim_round_clock (round_id, run_id, round_index, sim_at, account_day) VALUES ($1, $2, $3, $4, $5)", [
        roundId, cfg.runId, i, new Date(simAt), accountDayOf(new Date(simAt), cfg.accountingTz),
      ]);
    });

    const { rows: bal } = await pool.query("SELECT player_id, balance FROM wallet_accounts");
    const balance = new Map<string, number>(bal.map((r) => [r.player_id, Number(r.balance)]));
    const activeMachines = machines.filter((m) => created.has(m.index) && machineActiveOnDay(cfg.seed, m, day));
    await pool_map(activeMachines, cfg.concurrency, async (m) => {
      const hot = new Rng(cfg.seed, `hot:${m.index}:${day}`).int(gameCfg.numbers.min, gameCfg.numbers.max);
      {
        const seat = await ensureSeat(pool, cfg, m.index, seatBlock(cfg, i));
        const p = seat.player;
        const rng = new Rng(cfg.seed, `bid:${i}:${m.index}:${p}`);
        const planned = playerBids(rng, m, hot, gameCfg);
        if (!planned.length) return;
        const pid = playerId(cfg, m.index, p);
        const need = planned.reduce((s, b) => s + b.points, 0);
        if ((balance.get(pid) ?? 0) < need) {
          // Virtual points top-up (operator grant); recorded like any other GRANT.
          const amount = Math.max(cfg.startingBalance, need);
          await withTransaction(pool, (tx) => postWalletTransaction(tx, { playerId: pid, type: "GRANT", amount, idempotencyKey: `sim:topup:${pid}:${i}`, note: "simulation top-up (virtual)" }));
          stats.topUps++;
          stats.topUpPoints += amount;
        }
        const ctx: BidContext = { machineId: machineId(cfg, m.index), playerId: pid, sessionId: seat.session };
        for (const [k, b] of planned.entries()) {
          const req = { requestId: `r${i}m${m.index}p${p}b${k}`, roundId, number: b.number, points: b.points };
          const r = await placeBid(pool, ctx, req);
          if (r.ok) {
            stats.bidsPlaced++;
            stats.bidPoints += b.points;
          } else {
            stats.rejections[r.code] = (stats.rejections[r.code] ?? 0) + 1;
          }
          if (r.ok && events.reconnectRate && rng.chance(events.reconnectRate)) {
            // Terminal reconnect: the same request is re-sent; it must be answered from the stored outcome.
            stats.reconnectResends++;
            const again = await placeBid(pool, ctx, req);
            if (!again.ok || !again.duplicate || again.res.bet?.betId !== r.res.bet?.betId) stats.reconnectMismatches++;
          }
        }
      }
    });

    const crash = events.restartRate > 0 && new Rng(cfg.seed, `restart:${i}`).chance(events.restartRate);
    await settleRound(pool, resolution, roundId, crash, stats);
    await pool.query("UPDATE sim_runs SET next_round = $2 WHERE id = $1", [cfg.runId, i + 1]);
    if (i >= nextLog) {
      opts.log(`round ${i + 1}/${lastRound} · day ${day + 1}/${cfg.days} · ${stats.bidsPlaced} bids · ${Math.round((Date.now() - t0) / 1000)}s`);
      nextLog = i + Math.max(1, Math.floor(lastRound / 20));
    }
  }
  stats.elapsedMs = Date.now() - t0;
  await pool.query("UPDATE sim_runs SET finished_at = CASE WHEN next_round >= $2 THEN now() END, stats = stats || $3::jsonb WHERE id = $1", [
    cfg.runId, totalRounds, JSON.stringify({ [`session_${Date.now()}`]: stats }),
  ]);
  return stats;
}
