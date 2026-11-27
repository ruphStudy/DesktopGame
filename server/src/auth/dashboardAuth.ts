import type { FastifyReply, FastifyRequest } from "fastify";
import { writeAudit } from "../audit.js";
import type { Pool } from "../db/pool.js";
import { Errors } from "../http/errors.js";
import { dummyVerify, hashSecret, randomToken, sha256, verifySecret } from "./crypto.js";

export const SESSION_COOKIE = "gz_session";
export const SESSION_ABSOLUTE_HOURS = 8;
export const SESSION_IDLE_MINUTES = 30;
export const MAX_FAILED_LOGINS = 5;
export const LOGIN_LOCK_MINUTES = 15;
export const MIN_PASSWORD_LENGTH = 12;

export type Role = "ADMIN" | "OPERATOR";

export interface DashboardUser {
  userId: string;
  email: string;
  role: Role;
  operatorId: string | null; // null for ADMIN
  sessionId: string;
}

declare module "fastify" {
  interface FastifyRequest {
    dashboardUser?: DashboardUser;
  }
}

export function validatePassword(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw Object.assign(new Error(`password must be at least ${MIN_PASSWORD_LENGTH} characters`), { statusCode: 400 });
  }
}

export async function createDashboardUser(
  pool: Pool,
  input: { email: string; password: string; role: Role; operatorId: string | null },
  actor: { type: "ADMIN" | "SYSTEM"; id: string | null },
): Promise<{ id: string; email: string; role: Role; operatorId: string | null }> {
  validatePassword(input.password);
  const email = input.email.trim().toLowerCase();
  const hash = await hashSecret(input.password);
  const { rows } = await pool.query(
    `INSERT INTO dashboard_users (email, password_hash, role, operator_id) VALUES ($1, $2, $3, $4) RETURNING id`,
    [email, hash, input.role, input.role === "ADMIN" ? null : input.operatorId],
  );
  await writeAudit(pool, actor, "dashboard_user.create", "dashboard_user", rows[0].id, null, { email, role: input.role, operatorId: input.operatorId });
  return { id: rows[0].id, email, role: input.role, operatorId: input.role === "ADMIN" ? null : input.operatorId };
}

/** Email + password login with lockout. Returns a raw session token for the cookie. */
export async function loginDashboard(
  pool: Pool,
  input: { email: string; password: string; ip?: string; userAgent?: string },
): Promise<{ token: string; user: Omit<DashboardUser, "sessionId">; expiresAt: Date }> {
  const email = input.email.trim().toLowerCase();
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.role, u.operator_id, u.password_hash, u.active, u.locked_until, o.active AS operator_active
       FROM dashboard_users u LEFT JOIN operators o ON o.id = u.operator_id
      WHERE lower(u.email) = $1`,
    [email],
  );
  const u = rows[0];
  if (!u || !u.active || (u.role === "OPERATOR" && !u.operator_active)) {
    await dummyVerify(input.password);
    throw Errors.invalidCredentials();
  }
  if (u.locked_until && (u.locked_until as Date).getTime() > Date.now()) throw Errors.locked("ACCOUNT_LOCKED", u.locked_until);

  if (!(await verifySecret(input.password, u.password_hash))) {
    const { rows: upd } = await pool.query(
      `UPDATE dashboard_users
          SET failed_login_attempts = CASE WHEN failed_login_attempts + 1 >= $2 THEN 0 ELSE failed_login_attempts + 1 END,
              locked_until = CASE WHEN failed_login_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
        WHERE id = $1 RETURNING locked_until`,
      [u.id, MAX_FAILED_LOGINS, LOGIN_LOCK_MINUTES],
    );
    const lockedUntil = upd[0]?.locked_until as Date | null;
    if (lockedUntil && lockedUntil.getTime() > Date.now()) throw Errors.locked("ACCOUNT_LOCKED", lockedUntil);
    throw Errors.invalidCredentials();
  }

  const token = randomToken("ds");
  const { rows: s } = await pool.query(
    `INSERT INTO dashboard_sessions (user_id, token_hash, expires_at, ip, user_agent)
     VALUES ($1, $2, now() + make_interval(hours => $3), $4, $5) RETURNING expires_at`,
    [u.id, sha256(token), SESSION_ABSOLUTE_HOURS, input.ip ?? null, input.userAgent?.slice(0, 300) ?? null],
  );
  await pool.query("UPDATE dashboard_users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = $1", [u.id]);
  await writeAudit(pool, { type: u.role, id: u.id }, "dashboard.login", "dashboard_user", u.id);
  return {
    token,
    user: { userId: u.id, email: u.email, role: u.role, operatorId: u.operator_id },
    expiresAt: s[0].expires_at,
  };
}

/** Resolves a session token (cookie) to its user, enforcing absolute and idle expiry. */
export async function resolveDashboardSession(pool: Pool, token: string | undefined): Promise<DashboardUser | null> {
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT s.id, s.expires_at, s.last_seen_at, u.id AS user_id, u.email, u.role, u.operator_id, u.active,
            o.active AS operator_active
       FROM dashboard_sessions s
       JOIN dashboard_users u ON u.id = s.user_id
       LEFT JOIN operators o ON o.id = u.operator_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL`,
    [sha256(token)],
  );
  const s = rows[0];
  if (!s) return null;
  const now = Date.now();
  const expired =
    (s.expires_at as Date).getTime() <= now ||
    (s.last_seen_at as Date).getTime() < now - SESSION_IDLE_MINUTES * 60_000 ||
    !s.active ||
    (s.role === "OPERATOR" && !s.operator_active);
  if (expired) {
    await pool.query("UPDATE dashboard_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [s.id]);
    return null;
  }
  await pool.query("UPDATE dashboard_sessions SET last_seen_at = now() WHERE id = $1", [s.id]);
  return { userId: s.user_id, email: s.email, role: s.role, operatorId: s.operator_id, sessionId: s.id };
}

export async function logoutDashboard(pool: Pool, sessionId: string): Promise<void> {
  await pool.query("UPDATE dashboard_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [sessionId]);
}

export async function revokeUserSessions(pool: Pool, userId: string): Promise<void> {
  await pool.query("UPDATE dashboard_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
}

// ---------- Fastify guards ----------

export function dashboardGuard(pool: Pool, roles: Role[] = ["ADMIN", "OPERATOR"]) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    const user = await resolveDashboardSession(pool, req.cookies[SESSION_COOKIE]);
    if (!user) throw Errors.notAuthenticated();
    if (!roles.includes(user.role)) throw Errors.forbidden();
    req.dashboardUser = user;
  };
}

/** Operator scope: ADMIN → null (all), OPERATOR → their operator id. */
export function operatorScope(user: DashboardUser): string | null {
  return user.role === "ADMIN" ? null : user.operatorId;
}

/** Simple cookie header parser for Socket.IO handshakes. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}
