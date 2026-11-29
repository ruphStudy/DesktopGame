import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Actor } from "../audit.js";
import { dashboardGuard, operatorScope, type DashboardUser } from "../auth/dashboardAuth.js";
import { bearerToken, type TerminalTokens } from "../auth/terminalTokens.js";
import type { Pool } from "../db/pool.js";
import { Errors } from "../http/errors.js";
import { registerMachine } from "../machines/service.js";
import type { RealtimeHub } from "../realtime/hub.js";
import {
  activateWithLicense,
  currentLicenseFile,
  getLicense,
  getLicenseFile,
  importLicense,
  issueLicense,
  listIdentityChanges,
  listLicenses,
  machineLicenseState,
  migrateMachineIdentity,
  rebindMachine,
  renewLicense,
  revokeLicense,
} from "../licensing/service.js";
import { MAX_GRACE_DAYS, PLANS, VALID_GAMES, normalizeMachineId, type LicenseSigner } from "../licensing/signing.js";

// Unified licensing API (Sprint 9B) — replaces the GameLicence Express/MongoDB service.
// Admin: issue/renew/revoke/import. Operators: view + download their own machines' licenses.
// Terminals: license-based first activation and license sync. No payment endpoints.

const Id = z.object({ id: z.string().uuid() });
const actorOf = (u: DashboardUser): Actor => ({ type: u.role, id: u.userId });
const Plan = z.enum(Object.keys(PLANS) as [keyof typeof PLANS, ...(keyof typeof PLANS)[]]);
const Games = z.array(z.enum(VALID_GAMES)).min(1).max(VALID_GAMES.length).optional();
const Months = z.number().int().min(1).max(12).default(1);
const GraceDays = z.number().int().min(0).max(MAX_GRACE_DAYS).optional();
const MachineCode = z.string().min(1).max(64);
const Status = z.enum(["ACTIVE", "GRACE", "SCHEDULED", "EXPIRED", "REVOKED", "UNLINKED", "OPERATOR_MISMATCH"]).optional();

export function registerLicenseRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; hub: RealtimeHub; signer: LicenseSigner; tokens: TerminalTokens; enforced: boolean },
): void {
  const { pool, hub, signer, tokens } = deps;
  const anyUser = { preHandler: dashboardGuard(pool) };
  const admin = { preHandler: dashboardGuard(pool, ["ADMIN"]) };

  app.get("/api/v1/licenses/config", anyUser, async () => ({
    canIssue: signer.canSign,
    enforced: deps.enforced,
    formatVersion: signer.formatVersion,
    defaultGraceDays: signer.defaultGraceDays,
    maxGraceDays: MAX_GRACE_DAYS,
    plans: Object.entries(PLANS).map(([id, p]) => ({ id, name: p.name, games: p.games })),
    games: VALID_GAMES,
  }));

  app.get("/api/v1/licenses", anyUser, async (req) => {
    const q = z.object({ status: Status, machineId: z.string().uuid().optional(), operatorId: z.string().uuid().optional() }).parse(req.query);
    const scope = operatorScope(req.dashboardUser!);
    return { licenses: await listLicenses(pool, { ...q, operatorId: scope ?? q.operatorId ?? null }) };
  });

  app.get("/api/v1/licenses/:id", anyUser, async (req) => getLicense(pool, Id.parse(req.params).id, operatorScope(req.dashboardUser!)));

  app.get("/api/v1/licenses/:id/file", anyUser, async (req, reply) => {
    const u = req.dashboardUser!;
    const f = await getLicenseFile(pool, actorOf(u), Id.parse(req.params).id, operatorScope(u));
    return reply
      .header("content-type", "application/octet-stream")
      .header("content-disposition", `attachment; filename="${f.fileName}"`)
      .header("cache-control", "no-store")
      .send(f.content);
  });

  app.post("/api/v1/licenses", admin, async (req) => {
    const body = z
      .object({ machineId: z.string().uuid(), plan: Plan, games: Games, months: Months, validFrom: z.string().datetime().optional(), graceDays: GraceDays })
      .parse(req.body);
    return issueLicense(pool, signer, actorOf(req.dashboardUser!), body);
  });

  // Unified registration: operator + machine + first license in one step.
  app.post("/api/v1/licenses/register", admin, async (req) => {
    const body = z
      .object({ operatorId: z.string().uuid(), machineCode: z.string().min(1).max(64), machineName: z.string().min(1).max(120), plan: Plan, games: Games, months: Months })
      .parse(req.body);
    const actor = actorOf(req.dashboardUser!);
    const code = normalizeMachineId(body.machineCode).replace(/[^A-Z0-9]/g, "");
    const { rows } = await pool.query("SELECT id, operator_id FROM machines WHERE machine_code = $1", [code]);
    let machineId = rows[0]?.id as string | undefined;
    if (machineId && rows[0].operator_id !== body.operatorId) throw Errors.conflict("MACHINE_OWNED_BY_OTHER_OPERATOR");
    if (!machineId) machineId = (await registerMachine(pool, actor, { machineCode: code, name: body.machineName, operatorId: body.operatorId })).id;
    const license = await issueLicense(pool, signer, actor, { machineId, plan: body.plan, games: body.games, months: body.months });
    return { machineId, license };
  });

  app.post("/api/v1/licenses/:id/renew", admin, async (req) => {
    const { months } = z.object({ months: Months }).parse(req.body ?? {});
    return renewLicense(pool, signer, actorOf(req.dashboardUser!), Id.parse(req.params).id, months);
  });

  app.post("/api/v1/licenses/:id/revoke", admin, async (req) => {
    const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
    return revokeLicense(pool, hub, actorOf(req.dashboardUser!), Id.parse(req.params).id, reason);
  });

  // Register an existing signed .license file (legacy GameLicence / offline generator).
  app.post("/api/v1/licenses/import", admin, async (req) => {
    const { content } = z.object({ content: z.string().min(10).max(16 * 1024) }).parse(req.body);
    return importLicense(pool, signer, actorOf(req.dashboardUser!), content);
  });

  app.get("/api/v1/licenses/legacy-orders", admin, async () => {
    const { rows } = await pool.query(
      `SELECT legacy_id, machine_code, plan, status, license_id, issued_at, expires_at, created_at
         FROM legacy_license_orders ORDER BY created_at DESC NULLS LAST LIMIT 500`,
    );
    return { orders: rows };
  });

  // Admin: bind the machine record to a new machine ID (reinstalled/replaced PC). Confirmation =
  // the machine's exact name; a reason is required and recorded.
  app.post("/api/v1/machines/:id/rebind", admin, async (req) => {
    const body = z
      .object({ newMachineCode: MachineCode, reason: z.string().trim().min(5).max(300), confirmName: z.string().min(1).max(120) })
      .parse(req.body);
    return rebindMachine(pool, signer, hub, actorOf(req.dashboardUser!), Id.parse(req.params).id, body);
  });

  app.get("/api/v1/machines/:id/identity-history", admin, async (req) => ({ changes: await listIdentityChanges(pool, Id.parse(req.params).id) }));

  // ---------- Terminal ----------
  app.post("/api/v1/terminals/activate-license", async (req) => {
    const body = z.object({ machineCode: MachineCode, legacyMachineCode: MachineCode.optional(), license: z.string().min(10).max(16 * 1024) }).parse(req.body);
    return activateWithLicense(pool, signer, body);
  });

  // Terminal: one-time move from the legacy fingerprint to the stable machine ID (see service).
  app.post("/api/v1/terminals/identity", async (req) => {
    const token = bearerToken(req.headers.authorization);
    if (!token) throw Errors.notAuthenticated();
    const t = await tokens.authenticate(pool, token, { skipLicense: true });
    const body = z.object({ machineCode: MachineCode, legacyMachineCode: MachineCode.optional() }).parse(req.body);
    return migrateMachineIdentity(pool, signer, t.machineId, body);
  });

  // Works while the license is invalid so a terminal can pick up its renewal.
  app.get("/api/v1/terminals/license", async (req) => {
    const token = bearerToken(req.headers.authorization);
    if (!token) throw Errors.notAuthenticated();
    const t = await tokens.authenticate(pool, token, { skipLicense: true });
    const [state, file] = await Promise.all([machineLicenseState(pool, t.machineId), currentLicenseFile(pool, t.machineId)]);
    // serverTime rides on an authenticated response: the desktop uses it to recover from a
    // previously wrong PC clock (never to extend expiry).
    return { state, license: file, serverTime: Date.now() };
  });
}
