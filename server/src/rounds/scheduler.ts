import type { RoundPhase } from "../../../shared/protocol/index.js";
import { getActiveConfig } from "../config/service.js";
import { generateSeed, seedCommitment } from "../engine/result.js";
import type { Pool, PoolClient } from "../db/pool.js";
import { withTransaction } from "../db/tx.js";
import { ROUND_COLUMNS, getConfigVersion, getLiveRound, toRoundRow, type RoundRow } from "./repo.js";
import type { RoundResolution } from "./resolution.js";

const LEADER_LOCK_KEY = 727_002; // advisory lock: only one scheduler drives rounds
const TICK_MS = 250;
const LEADER_RETRY_MS = 5_000;
const SPIN_LEAD_MS = 500; // gap between result commit and spin start so the broadcast arrives first

export interface RoundListener {
  /** Called after every committed transition with the new row and the previous phase (null = newly opened). */
  onTransition(round: RoundRow, previous: RoundPhase | null): void;
}

type Log = { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };

/**
 * Drives the single shared round from persisted timestamps:
 * OPEN → (locks_at) LOCKED → (resolves_at) RESOLVING → (resolution) SPINNING → (spin_ends_at) SETTLED → (revealHoldMs) next OPEN.
 * State lives only in the database, so a restart resumes the same timeline.
 */
export class RoundScheduler {
  private leader: PoolClient | null = null;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private stopped = false;
  private pendingLogged = new Set<string>();

  constructor(
    private readonly pool: Pool,
    private readonly resolution: RoundResolution,
    private readonly listener: RoundListener,
    private readonly log: Log,
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.acquireLeadership();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    while (this.ticking) await new Promise((r) => setTimeout(r, 20));
    if (this.leader) {
      await this.leader.query("SELECT pg_advisory_unlock($1)", [LEADER_LOCK_KEY]).catch(() => undefined);
      this.leader.release();
      this.leader = null;
    }
  }

  get isLeader(): boolean {
    return this.leader !== null;
  }

  private schedule(ms: number, fn: () => void): void {
    if (this.stopped) return;
    this.timer = setTimeout(fn, ms);
    this.timer.unref?.();
  }

  private async acquireLeadership(): Promise<void> {
    if (this.stopped) return;
    try {
      const client = await this.pool.connect();
      const { rows } = await client.query("SELECT pg_try_advisory_lock($1) AS ok", [LEADER_LOCK_KEY]);
      if (!rows[0].ok) {
        client.release();
        this.log.warn({}, "round scheduler: another instance holds leadership; retrying");
        return this.schedule(LEADER_RETRY_MS, () => void this.acquireLeadership());
      }
      client.on("error", () => {
        // Lost the leader connection (DB restart): the lock is gone with it.
        this.leader = null;
        this.log.error({}, "round scheduler: leader connection lost");
        this.schedule(LEADER_RETRY_MS, () => void this.acquireLeadership());
      });
      this.leader = client;
      this.log.info({}, "round scheduler: leader");
      this.schedule(0, () => void this.loop());
    } catch (err) {
      this.log.error({ err: (err as Error).message }, "round scheduler: leadership attempt failed");
      this.schedule(LEADER_RETRY_MS, () => void this.acquireLeadership());
    }
  }

  private async loop(): Promise<void> {
    if (this.stopped || !this.leader) return;
    this.ticking = true;
    try {
      // Catch up through any overdue transitions (e.g. after downtime) in one pass.
      for (let i = 0; i < 6 && !this.stopped; i++) {
        if (!(await this.step())) break;
      }
    } catch (err) {
      this.log.error({ err: (err as Error).message }, "round scheduler: tick failed");
    } finally {
      this.ticking = false;
    }
    this.schedule(TICK_MS, () => void this.loop());
  }

  /** Performs at most one transition. Returns true if something changed. */
  async step(): Promise<boolean> {
    const result = await withTransaction(this.pool, async (tx) => {
      const { rows: nowRows } = await tx.query("SELECT now() AS now");
      const now = (nowRows[0].now as Date).getTime();
      const live = await getLiveRound(tx, true);

      if (!live) return this.openIfDue(tx, now);

      const cfg = await getConfigVersion(tx, live.configVersion);
      switch (live.phase) {
        case "OPEN":
          if (now < live.locksAt.getTime()) return null;
          return this.transition(tx, live, "LOCKED", "");
        case "LOCKED":
          if (now < live.resolvesAt.getTime()) return null;
          return this.transition(tx, live, "RESOLVING", "");
        case "RESOLVING": {
          const outcome = await this.resolution.resolve(tx, live, cfg);
          if (!outcome) {
            if (!this.pendingLogged.has(live.id)) {
              this.pendingLogged.add(live.id);
              this.log.warn({ roundId: live.id }, "round waiting in RESOLVING: no result resolution configured (Sprint 6)");
            }
            return null;
          }
          const { min, max } = cfg.timing.spinDurationMs;
          const duration = Math.min(max, Math.max(min, Math.round(outcome.spinDurationMs)));
          return this.transition(
            tx,
            live,
            "SPINNING",
            `, winning_number = $3, resolved_at = now(),
               spin_start_at = now() + make_interval(secs => $4::float8 / 1000),
               spin_ends_at  = now() + make_interval(secs => ($4::float8 + $5::float8) / 1000)`,
            [outcome.winningNumber, SPIN_LEAD_MS, duration],
          );
        }
        case "SPINNING":
          if (!live.spinEndsAt || now < live.spinEndsAt.getTime()) return null;
          return this.transition(tx, live, "SETTLED", ", settled_at = now()");
        default:
          return null;
      }
    });
    if (!result) return false;
    this.listener.onTransition(result.round, result.previous);
    return true;
  }

  private async transition(
    tx: PoolClient,
    live: RoundRow,
    to: RoundPhase,
    extraSet: string,
    extraParams: unknown[] = [],
  ): Promise<{ round: RoundRow; previous: RoundPhase } | null> {
    // Compare-and-set on phase guards against any concurrent writer.
    const { rows } = await tx.query(
      `UPDATE rounds SET phase = '${to}'${extraSet} WHERE id = $1 AND phase = $2 RETURNING ${ROUND_COLUMNS}`,
      [live.id, live.phase, ...extraParams],
    );
    if (!rows[0]) return null;
    return { round: toRoundRow(rows[0]), previous: live.phase };
  }

  private async openIfDue(tx: PoolClient, now: number): Promise<{ round: RoundRow; previous: null } | null> {
    const { rows: last } = await tx.query(
      "SELECT settled_at, config_version FROM rounds WHERE phase = 'SETTLED' ORDER BY settled_at DESC LIMIT 1",
    );
    if (last[0]) {
      const prevCfg = await getConfigVersion(tx, last[0].config_version);
      if (now < (last[0].settled_at as Date).getTime() + prevCfg.timing.revealHoldMs) return null;
    }
    const active = await getActiveConfig(tx);
    if (!active) throw new Error("no active payout config");
    const { roundSeconds, lockMs } = active.config.timing;
    // ON CONFLICT: the one-live-round unique index makes duplicate creation impossible.
    // Commit-reveal: the secret seed is drawn now and only its SHA-256 commitment is public.
    const seed = generateSeed();
    const { rows } = await tx.query(
      `INSERT INTO rounds (phase, config_version, rule_version, opens_at, locks_at, resolves_at, seed_commitment)
       VALUES ('OPEN', $1, $2, now(),
               now() + make_interval(secs => $3),
               now() + make_interval(secs => $3) + make_interval(secs => $4::float8 / 1000), $5)
       ON CONFLICT DO NOTHING RETURNING ${ROUND_COLUMNS}`,
      [active.version, active.ruleVersion, roundSeconds, lockMs, seedCommitment(seed)],
    );
    if (!rows[0]) return null;
    await tx.query("INSERT INTO round_seeds (round_id, server_seed) VALUES ($1, $2)", [rows[0].id, seed]);
    return { round: toRoundRow(rows[0]), previous: null };
  }
}
