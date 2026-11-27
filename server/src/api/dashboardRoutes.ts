import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { writeAudit, type Actor } from "../audit.js";
import {
  SESSION_ABSOLUTE_HOURS,
  SESSION_COOKIE,
  createDashboardUser,
  dashboardGuard,
  loginDashboard,
  logoutDashboard,
  operatorScope,
  revokeUserSessions,
  type DashboardUser,
} from "../auth/dashboardAuth.js";
import type { Pool } from "../db/pool.js";
import { Errors } from "../http/errors.js";
import {
  getMachine,
  issueActivationCode,
  listMachines,
  registerMachine,
  revokeActivationCodes,
  revokeMachine,
  updateMachine,
} from "../machines/service.js";
import { createPlayer, listPlayers, updatePlayer } from "../players/service.js";
import type { RealtimeHub } from "../realtime/hub.js";
import { withTransaction } from "../db/tx.js";
import { postWalletTransaction } from "../wallet/wallet.js";

const actorOf = (u: DashboardUser): Actor => ({ type: u.role, id: u.userId });
const Id = z.object({ id: z.string().uuid() });

export function registerDashboardRoutes(app: FastifyInstance, deps: { pool: Pool; hub: RealtimeHub; cookieSecure: boolean }): void {
  const { pool, hub } = deps;
  const anyUser = { preHandler: dashboardGuard(pool) };
  const adminOnly = { preHandler: dashboardGuard(pool, ["ADMIN"]) };

  // ---------- Auth ----------
  app.post("/api/v1/auth/login", async (req, reply) => {
    const body = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }).parse(req.body);
    const { token, user, expiresAt } = await loginDashboard(pool, { ...body, ip: req.ip, userAgent: req.headers["user-agent"] });
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: deps.cookieSecure,
      sameSite: "strict",
      path: "/",
      maxAge: SESSION_ABSOLUTE_HOURS * 3600,
    });
    return { user, expiresAt: expiresAt.toISOString() };
  });

  app.post("/api/v1/auth/logout", anyUser, async (req, reply) => {
    await logoutDashboard(pool, req.dashboardUser!.sessionId);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/v1/auth/me", anyUser, async (req) => {
    const { sessionId: _s, ...user } = req.dashboardUser!;
    return { user };
  });

  // ---------- Operators & users (admin) ----------
  app.get("/api/v1/operators", adminOnly, async () => {
    const { rows } = await pool.query("SELECT id, name, active, created_at FROM operators ORDER BY name");
    return { operators: rows };
  });

  app.post("/api/v1/operators", adminOnly, async (req) => {
    const body = z.object({ name: z.string().min(1).max(120) }).parse(req.body);
    const { rows } = await pool.query("INSERT INTO operators (name) VALUES ($1) RETURNING id, name, active", [body.name.trim()]);
    await writeAudit(pool, actorOf(req.dashboardUser!), "operator.create", "operator", rows[0].id, null, rows[0]);
    return rows[0];
  });

  app.post("/api/v1/dashboard-users", adminOnly, async (req) => {
    const body = z
      .object({
        email: z.string().email().max(200),
        password: z.string().min(12).max(200),
        role: z.enum(["ADMIN", "OPERATOR"]),
        operatorId: z.string().uuid().nullable().default(null),
      })
      .refine((b) => (b.role === "OPERATOR") === (b.operatorId !== null), "operatorId required for OPERATOR only")
      .parse(req.body);
    const u = req.dashboardUser!;
    return createDashboardUser(pool, body, { type: "ADMIN", id: u.userId });
  });

  app.patch("/api/v1/dashboard-users/:id", adminOnly, async (req) => {
    const { id } = Id.parse(req.params);
    const body = z.object({ active: z.boolean() }).parse(req.body);
    const { rowCount } = await pool.query("UPDATE dashboard_users SET active = $2 WHERE id = $1", [id, body.active]);
    if (!rowCount) throw Errors.notFound("user");
    if (!body.active) await revokeUserSessions(pool, id);
    await writeAudit(pool, actorOf(req.dashboardUser!), "dashboard_user.update", "dashboard_user", id, null, body);
    return { ok: true };
  });

  // ---------- Machines ----------
  app.get("/api/v1/machines", anyUser, async (req) => ({ machines: await listMachines(pool, operatorScope(req.dashboardUser!)) }));

  app.get("/api/v1/machines/:id", anyUser, async (req) => getMachine(pool, Id.parse(req.params).id, operatorScope(req.dashboardUser!)));

  app.post("/api/v1/machines", adminOnly, async (req) => {
    const body = z.object({ machineCode: z.string().min(1).max(64), name: z.string().min(1).max(120), operatorId: z.string().uuid() }).parse(req.body);
    return registerMachine(pool, actorOf(req.dashboardUser!), body);
  });

  app.patch("/api/v1/machines/:id", adminOnly, async (req) => {
    const body = z.object({ name: z.string().min(1).max(120).optional(), operatorId: z.string().uuid().optional() }).parse(req.body);
    const m = await updateMachine(pool, actorOf(req.dashboardUser!), Id.parse(req.params).id, body);
    if (body.operatorId) hub.playerSessionEnded(m.id, "DISABLED");
    return m;
  });

  app.post("/api/v1/machines/:id/activation-code", adminOnly, async (req) =>
    issueActivationCode(pool, actorOf(req.dashboardUser!), Id.parse(req.params).id),
  );

  app.delete("/api/v1/machines/:id/activation-code", adminOnly, async (req) => ({
    revoked: await revokeActivationCodes(pool, actorOf(req.dashboardUser!), Id.parse(req.params).id),
  }));

  app.post("/api/v1/machines/:id/revoke", adminOnly, async (req) =>
    revokeMachine(pool, hub, actorOf(req.dashboardUser!), Id.parse(req.params).id),
  );

  // ---------- Players (operator-scoped) ----------
  app.get("/api/v1/players", anyUser, async (req) => ({ players: await listPlayers(pool, operatorScope(req.dashboardUser!)) }));

  app.post("/api/v1/players", anyUser, async (req) => {
    const u = req.dashboardUser!;
    const body = z
      .object({
        playerCode: z.string().min(3).max(32).regex(/^[A-Za-z0-9_-]+$/),
        displayName: z.string().min(1).max(80),
        pin: z.string(),
        operatorId: z.string().uuid().optional(),
      })
      .parse(req.body);
    const operatorId = u.role === "ADMIN" ? body.operatorId : u.operatorId;
    if (!operatorId) throw Object.assign(new Error("operatorId required"), { statusCode: 400 });
    if (u.role === "OPERATOR" && body.operatorId && body.operatorId !== u.operatorId) throw Errors.forbidden();
    return createPlayer(pool, actorOf(u), { ...body, operatorId });
  });

  // Virtual points only: operators/admins grant points; no purchase or redemption path exists.
  app.post("/api/v1/players/:id/grants", anyUser, async (req) => {
    const u = req.dashboardUser!;
    const { id } = Id.parse(req.params);
    const body = z
      .object({
        amount: z.number().int().positive().max(1_000_000),
        note: z.string().max(200).optional(),
        idempotencyKey: z.string().min(8).max(64).optional(),
      })
      .parse(req.body);
    const scope = operatorScope(u);
    const { rows } = await pool.query("SELECT operator_id FROM players WHERE id = $1", [id]);
    if (!rows[0] || (scope && rows[0].operator_id !== scope)) throw Errors.notFound("player");
    const result = await withTransaction(pool, (tx) =>
      postWalletTransaction(tx, {
        playerId: id,
        type: "GRANT",
        amount: body.amount,
        actorUserId: u.userId,
        idempotencyKey: body.idempotencyKey ? `grant:${body.idempotencyKey}` : null,
        note: body.note ?? null,
      }),
    );
    if (!result.duplicate) await writeAudit(pool, actorOf(u), "wallet.grant", "player", id, null, { amount: body.amount });
    return { balance: result.balance, transactionId: result.transactionId, duplicate: result.duplicate };
  });

  app.patch("/api/v1/players/:id", anyUser, async (req) => {
    const body = z
      .object({
        displayName: z.string().min(1).max(80).optional(),
        active: z.boolean().optional(),
        pin: z.string().optional(),
        unlock: z.boolean().optional(),
      })
      .parse(req.body);
    const u = req.dashboardUser!;
    await updatePlayer(pool, hub, actorOf(u), Id.parse(req.params).id, operatorScope(u), body);
    return { ok: true };
  });
}
