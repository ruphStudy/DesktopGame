import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { writeAudit, type Actor } from "../audit.js";
import { hashSecret } from "../auth/crypto.js";
import { dashboardGuard, revokeUserSessions, validatePassword, type DashboardUser } from "../auth/dashboardAuth.js";
import { getActiveConfig, publishConfigVersion } from "../config/service.js";
import { withOverrides } from "../config/schema.js";
import { pendingMigrations } from "../db/migrate.js";
import { pingDatabase, type Pool } from "../db/pool.js";
import { Errors } from "../http/errors.js";
import { getLiveRound, toSnapshot } from "../rounds/repo.js";
import type { RoundScheduler } from "../rounds/scheduler.js";

// Central admin APIs (Sprint 9). ADMIN only. There is deliberately no endpoint that
// sets a round result, edits a settled round, edits a ledger or sets a balance.

const Id = z.object({ id: z.string().uuid() });
const actorOf = (u: DashboardUser): Actor => ({ type: u.role, id: u.userId });

const band = z.object({ min: z.number().min(0).max(100), max: z.number().min(0).max(100) });
/** Editable fields only; multiplier and numbers stay fixed (schema also enforces 9× and 1–10). */
const ConfigPatch = z
  .object({
    resultEngine: z.enum(["UNIFORM_RANDOM_V1", "TARGET_BALANCED_V1"]).optional(),
    targetPayoutPct: z.number().min(0).max(100).optional(),
    preferredBand: band.optional(),
    acceptableBand: band.optional(),
    warmup: z.object({ rounds: z.number().int().min(0), minBetVolume: z.number().int().min(0), weight: z.number().min(0).max(1) }).partial().optional(),
    timing: z
      .object({
        roundSeconds: z.number().int(),
        lockMs: z.number().int(),
        spinDurationMs: z.object({ min: z.number().int(), max: z.number().int() }),
        revealHoldMs: z.number().int(),
      })
      .partial()
      .optional(),
    limits: z.object({ minBet: z.number().int(), maxBetPerNumber: z.number().int(), maxBetPerRound: z.number().int() }).partial().optional(),
  })
  .strict();

export function registerAdminRoutes(app: FastifyInstance, deps: { pool: Pool; scheduler: RoundScheduler; startedAt: Date }): void {
  const { pool } = deps;
  const admin = { preHandler: dashboardGuard(pool, ["ADMIN"]) };

  // ---------- Operators ----------
  app.get("/api/v1/admin/operators", admin, async () => {
    const { rows } = await pool.query(
      `SELECT o.id, o.name, o.active, o.created_at,
              (SELECT count(*)::int FROM machines m WHERE m.operator_id = o.id) AS machines,
              (SELECT count(*)::int FROM machines m WHERE m.operator_id = o.id AND m.is_online) AS online,
              (SELECT count(*)::int FROM players p WHERE p.operator_id = o.id) AS players,
              (SELECT count(*)::int FROM dashboard_users u WHERE u.operator_id = o.id) AS staff
         FROM operators o ORDER BY o.name`,
    );
    return { operators: rows };
  });

  app.patch("/api/v1/operators/:id", admin, async (req) => {
    const { id } = Id.parse(req.params);
    const body = z.object({ name: z.string().min(1).max(120).optional(), active: z.boolean().optional() }).parse(req.body);
    const { rows: before } = await pool.query("SELECT name, active FROM operators WHERE id = $1", [id]);
    if (!before[0]) throw Errors.notFound("operator");
    const { rows } = await pool.query(
      "UPDATE operators SET name = COALESCE($2, name), active = COALESCE($3, active) WHERE id = $1 RETURNING id, name, active",
      [id, body.name?.trim() ?? null, body.active ?? null],
    );
    if (body.active === false) {
      // Operator staff sessions end immediately (sessions also re-check operator.active).
      await pool.query(
        "UPDATE dashboard_sessions SET revoked_at = now() WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM dashboard_users WHERE operator_id = $1)",
        [id],
      );
    }
    await writeAudit(pool, actorOf(req.dashboardUser!), "operator.update", "operator", id, before[0], rows[0]);
    return rows[0];
  });

  // ---------- Staff (dashboard users) ----------
  app.get("/api/v1/dashboard-users", admin, async () => {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.role, u.operator_id, o.name AS operator_name, u.active, u.locked_until, u.last_login_at, u.created_at
         FROM dashboard_users u LEFT JOIN operators o ON o.id = u.operator_id ORDER BY u.role, u.email`,
    );
    return { users: rows };
  });

  app.post("/api/v1/dashboard-users/:id/password", admin, async (req) => {
    const { id } = Id.parse(req.params);
    const { password } = z.object({ password: z.string().max(200) }).parse(req.body);
    validatePassword(password);
    const { rowCount } = await pool.query(
      "UPDATE dashboard_users SET password_hash = $2, failed_login_attempts = 0, locked_until = NULL WHERE id = $1",
      [id, await hashSecret(password)],
    );
    if (!rowCount) throw Errors.notFound("user");
    await revokeUserSessions(pool, id);
    await writeAudit(pool, actorOf(req.dashboardUser!), "dashboard_user.password_reset", "dashboard_user", id);
    return { ok: true };
  });

  // ---------- Configuration & rules (versioned; apply from the next round) ----------
  app.get("/api/v1/config", admin, async () => {
    const active = await getActiveConfig(pool);
    const { rows: versions } = await pool.query(
      `SELECT c.version, c.is_active, c.note, c.created_at, c.config, u.email AS created_by
         FROM payout_config c LEFT JOIN dashboard_users u ON u.id = c.created_by ORDER BY c.version DESC`,
    );
    const { rows: rules } = await pool.query(
      `SELECT r.version, r.config_version, r.title, r.body, r.is_active, r.published_at, u.email AS published_by
         FROM result_rules r LEFT JOIN dashboard_users u ON u.id = r.published_by ORDER BY r.version DESC`,
    );
    const live = await getLiveRound(pool);
    return { active, versions, rules, liveRound: live ? { roundNumber: live.roundNumber, configVersion: live.configVersion, phase: live.phase } : null };
  });

  app.post("/api/v1/config", admin, async (req) => {
    const body = z.object({ changes: ConfigPatch, note: z.string().max(200).optional() }).parse(req.body);
    const active = await getActiveConfig(pool);
    if (!active) throw Errors.notFound("active config");
    let next;
    try {
      next = withOverrides(active.config, body.changes as never);
    } catch (e) {
      throw Object.assign(new Error((e as Error).message), { statusCode: 400 });
    }
    if (JSON.stringify(next) === JSON.stringify(active.config)) throw Errors.conflict("NO_CHANGES", "configuration is unchanged");
    const v = await publishConfigVersion(pool, { config: next, actorUserId: req.dashboardUser!.userId, note: body.note });
    return { ...v, appliesFrom: "next round" };
  });

  // ---------- Rounds (read-only; no result overrides) ----------
  app.get("/api/v1/rounds", admin, async (req) => {
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.coerce.number().int().optional() }).parse(req.query);
    const { rows } = await pool.query(
      `SELECT r.id, r.round_number, r.phase, r.opens_at, r.settled_at, r.winning_number, r.config_version, r.rule_version,
              rr.engine_id, rr.total_bet, rr.total_payout, rr.winning_bids,
              (rr.analysis->>'noCommonOutcomeSatisfiesAll')::boolean AS infeasible,
              (SELECT count(*)::int FROM machine_ledger l WHERE l.round_id = r.id) AS machines
         FROM rounds r LEFT JOIN round_results rr ON rr.round_id = r.id
        WHERE ($1::bigint IS NULL OR r.round_number < $1)
        ORDER BY r.round_number DESC LIMIT $2`,
      [q.before ?? null, q.limit],
    );
    return { rounds: rows.map((r) => ({ ...r, round_number: Number(r.round_number) })) };
  });

  app.get("/api/v1/rounds/:id", admin, async (req) => {
    const { id } = Id.parse(req.params);
    const { rows } = await pool.query(
      `SELECT r.id, r.round_number, r.phase, r.opens_at, r.locks_at, r.spin_start_at, r.settled_at, r.winning_number, r.seed_commitment,
              r.config_version, r.rule_version, rr.engine_id, rr.engine_version, rr.input_hash, rr.total_bet, rr.total_payout,
              rr.winning_bids, rr.per_number_bets, rr.candidate_costs, rr.analysis->'feasibility' AS feasibility,
              rr.analysis->'diagnostics' AS diagnostics, rr.analysis->'proof'->'tieSet' AS tie_set,
              rr.analysis->'noCommonOutcomeSatisfiesAll' AS infeasible
         FROM rounds r LEFT JOIN round_results rr ON rr.round_id = r.id WHERE r.id = $1`,
      [id],
    );
    if (!rows[0]) throw Errors.notFound("round");
    const { rows: machines } = await pool.query(
      `SELECT m.name, m.machine_code, l.bet, l.won, l.cum_bet_after, l.cum_won_after
         FROM machine_ledger l JOIN machines m ON m.id = l.machine_id WHERE l.round_id = $1 ORDER BY m.name`,
      [id],
    );
    return { round: { ...rows[0], round_number: Number(rows[0].round_number) }, machines };
  });

  // ---------- Audit log (append-only table; read-only here) ----------
  app.get("/api/v1/audit", admin, async (req) => {
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(500).default(100),
        before: z.coerce.number().int().optional(),
        action: z.string().max(80).optional(),
        entityType: z.string().max(40).optional(),
      })
      .parse(req.query);
    const { rows } = await pool.query(
      `SELECT a.id, a.created_at, a.actor_type, a.actor_id, u.email AS actor_email, a.action, a.entity_type, a.entity_id, a.before, a.after
         FROM audit_log a LEFT JOIN dashboard_users u ON u.id = a.actor_id
        WHERE ($1::bigint IS NULL OR a.id < $1)
          AND ($2::text IS NULL OR a.action ILIKE '%' || $2 || '%')
          AND ($3::text IS NULL OR a.entity_type = $3)
        ORDER BY a.id DESC LIMIT $4`,
      [q.before ?? null, q.action || null, q.entityType || null, q.limit],
    );
    return { entries: rows };
  });

  // ---------- System health ----------
  app.get("/api/v1/admin/health", admin, async () => {
    const database = await pingDatabase(pool);
    const pending = database ? await pendingMigrations(pool) : [];
    const active = database ? await getActiveConfig(pool) : null;
    const live = database ? await getLiveRound(pool) : null;
    const { rows: m } = database
      ? await pool.query(`SELECT count(*) FILTER (WHERE is_online)::int AS online, count(*) FILTER (WHERE status = 'ACTIVE')::int AS active, count(*)::int AS total FROM machines`)
      : { rows: [{ online: 0, active: 0, total: 0 }] };
    const now = Date.now();
    let roundStatus: "OK" | "WAITING" | "STALLED" = "OK";
    let roundNote = "";
    if (!live) {
      roundStatus = "WAITING";
      roundNote = "No live round (between rounds or scheduler not leader).";
    } else {
      const due =
        live.phase === "OPEN" ? live.locksAt.getTime() : live.phase === "LOCKED" ? live.resolvesAt.getTime() : live.phase === "RESOLVING" ? live.resolvesAt.getTime() : live.spinEndsAt?.getTime() ?? now;
      const overdueMs = now - due;
      if (overdueMs > 15_000) {
        roundStatus = "STALLED";
        roundNote = `${live.phase} overdue by ${Math.round(overdueMs / 1000)} s (check server logs; resolution retries automatically).`;
      }
    }
    const mem = process.memoryUsage();
    return {
      status: database && pending.length === 0 && active && roundStatus !== "STALLED" ? "healthy" : "degraded",
      serverTime: now,
      uptimeSeconds: Math.round((now - deps.startedAt.getTime()) / 1000),
      database,
      pendingMigrations: pending,
      activeConfig: active ? { version: active.version, ruleVersion: active.ruleVersion, engine: active.config.resultEngine } : null,
      scheduler: { leader: deps.scheduler.isLeader },
      round: live ? { ...toSnapshot(live), status: roundStatus, note: roundNote } : { status: roundStatus, note: roundNote },
      machines: m[0],
      pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      memoryMb: { rss: Math.round(mem.rss / 1e6), heapUsed: Math.round(mem.heapUsed / 1e6) },
    };
  });
}
