import crypto from "node:crypto";
import { writeAudit, type Actor } from "../audit.js";
import { randomToken, sha256 } from "../auth/crypto.js";
import type { Pool, PoolClient } from "../db/pool.js";
import { withTransaction } from "../db/tx.js";
import { ApiError, Errors } from "../http/errors.js";
import type { RealtimeHub } from "../realtime/hub.js";
import {
  MAX_GRACE_DAYS,
  PLANS,
  VALID_GAMES,
  addMonthsClamped,
  normalizeMachineId,
  parseLicenseFile,
  type LicenseFile,
  type LicenseSigner,
  type PlanId,
  type SignedLicenseFields,
} from "./signing.js";

// Unified licensing (Sprint 9B): one row per signed license; a machine's history is its rows.
// Server-side validity = linked to the machine, issued to the machine's current operator,
// not revoked, valid_from <= now < expires_at.

type Db = Pool | PoolClient;

export type LicenseInvalidReason = "NONE" | "REVOKED" | "EXPIRED" | "NOT_YET_VALID" | "OPERATOR_MISMATCH";

export interface LicenseRow {
  id: string;
  machineCode: string;
  machineId: string | null;
  machineName: string | null;
  operatorId: string | null;
  operatorName: string | null;
  customerId: string;
  customerName: string;
  plan: string;
  games: string[];
  issuedAt: string;
  validFrom: string;
  expiresAt: string;
  status: "ACTIVE" | "GRACE" | "SCHEDULED" | "EXPIRED" | "REVOKED" | "UNLINKED" | "OPERATOR_MISMATCH";
  formatVersion: number;
  graceDays: number;
  source: string;
  renewedFrom: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  activatedAt: string | null;
  createdAt: string;
}

const SELECT_LICENSE = `
  SELECT l.*, m.name AS machine_name, o.name AS operator_name,
         CASE WHEN l.revoked_at IS NOT NULL THEN 'REVOKED'
              WHEN l.machine_id IS NULL OR l.operator_id IS NULL THEN 'UNLINKED'
              WHEN l.operator_id <> m.operator_id THEN 'OPERATOR_MISMATCH'
              WHEN l.expires_at + make_interval(days => l.grace_days) <= now() THEN 'EXPIRED'
              WHEN l.expires_at <= now() THEN 'GRACE'
              WHEN l.valid_from > now() THEN 'SCHEDULED'
              ELSE 'ACTIVE' END AS status
    FROM licenses l
    LEFT JOIN machines m ON m.id = l.machine_id
    LEFT JOIN operators o ON o.id = l.operator_id`;

const iso = (v: unknown) => (v ? (v as Date).toISOString() : null);

function toLicense(r: Record<string, unknown>): LicenseRow {
  return {
    id: r.id as string,
    machineCode: r.machine_code as string,
    machineId: (r.machine_id as string) ?? null,
    machineName: (r.machine_name as string) ?? null,
    operatorId: (r.operator_id as string) ?? null,
    operatorName: (r.operator_name as string) ?? null,
    customerId: r.customer_id as string,
    customerName: r.customer_name as string,
    plan: r.plan as string,
    games: r.games as string[],
    issuedAt: r.issued_at as string,
    validFrom: iso(r.valid_from) as string,
    expiresAt: iso(r.expires_at) as string,
    status: r.status as LicenseRow["status"],
    formatVersion: Number(r.format_version ?? 1),
    graceDays: Number(r.grace_days ?? 0),
    source: r.source as string,
    renewedFrom: (r.renewed_from as string) ?? null,
    revokedAt: iso(r.revoked_at),
    revokedReason: (r.revoked_reason as string) ?? null,
    activatedAt: iso(r.activated_at),
    createdAt: iso(r.created_at) as string,
  };
}

async function getLicenseRow(db: Db, id: string): Promise<LicenseRow> {
  const { rows } = await db.query(`${SELECT_LICENSE} WHERE l.id = $1`, [id]);
  if (!rows[0]) throw Errors.notFound("license");
  return toLicense(rows[0]);
}

export async function listLicenses(
  pool: Pool,
  f: { operatorId?: string | null; machineId?: string; status?: string; limit?: number },
): Promise<LicenseRow[]> {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.operatorId) where.push(`(l.operator_id = $${args.push(f.operatorId)} OR m.operator_id = $${args.length})`);
  if (f.machineId) where.push(`l.machine_id = $${args.push(f.machineId)}`);
  const sql = `SELECT * FROM (${SELECT_LICENSE} ${where.length ? "WHERE " + where.join(" AND ") : ""}) x
               ${f.status ? `WHERE x.status = $${args.push(f.status)}` : ""}
               ORDER BY x.created_at DESC LIMIT ${Math.min(f.limit ?? 500, 1000)}`;
  const { rows } = await pool.query(sql, args);
  return rows.map(toLicense);
}

export async function getLicense(pool: Pool, id: string, operatorId: string | null): Promise<LicenseRow> {
  const l = await getLicenseRow(pool, id);
  if (operatorId && l.operatorId !== operatorId) throw Errors.notFound("license");
  return l;
}

/** Exact .license file (byte-identical to what was signed and issued). */
export async function getLicenseFile(pool: Pool, actor: Actor, id: string, operatorId: string | null): Promise<{ fileName: string; content: string }> {
  await getLicense(pool, id, operatorId);
  const { rows } = await pool.query("SELECT license_file FROM licenses WHERE id = $1", [id]);
  await writeAudit(pool, actor, "license.download", "license", id);
  return { fileName: `GameZone-${id}.license`, content: rows[0].license_file as string };
}

/** Machine's server-side license state (used by terminal authentication). */
export async function machineLicenseState(
  db: Db,
  machineId: string,
): Promise<{ valid: true; licenseId: string; expiresAt: string; inGrace: boolean; graceEndsAt: string | null } | { valid: false; reason: LicenseInvalidReason }> {
  const { rows } = await db.query(
    `SELECT l.id, l.expires_at, l.grace_days, l.revoked_at IS NOT NULL AS revoked, l.operator_id = m.operator_id AS op_ok,
            l.valid_from <= now() AS started,
            l.expires_at + make_interval(days => l.grace_days) > now() AS unexpired,
            l.expires_at <= now() AS in_grace
       FROM machines m JOIN licenses l ON l.machine_id = m.id
      WHERE m.id = $1
      ORDER BY (l.revoked_at IS NULL AND l.operator_id = m.operator_id AND l.valid_from <= now()
                AND l.expires_at + make_interval(days => l.grace_days) > now()) DESC,
               (l.revoked_at IS NULL) DESC, l.expires_at DESC
      LIMIT 1`,
    [machineId],
  );
  const r = rows[0];
  if (!r) return { valid: false, reason: "NONE" };
  if (r.revoked) return { valid: false, reason: "REVOKED" };
  if (!r.op_ok) return { valid: false, reason: "OPERATOR_MISMATCH" };
  if (!r.unexpired) return { valid: false, reason: "EXPIRED" };
  if (!r.started) return { valid: false, reason: "NOT_YET_VALID" };
  const exp = r.expires_at as Date;
  const graceDays = Number(r.grace_days ?? 0);
  return {
    valid: true,
    licenseId: r.id,
    expiresAt: exp.toISOString(),
    inGrace: !!r.in_grace,
    graceEndsAt: graceDays > 0 ? new Date(exp.getTime() + graceDays * 86_400_000).toISOString() : null,
  };
}

export const licenseInvalid = (reason: LicenseInvalidReason) =>
  new ApiError(403, "LICENSE_INVALID", `machine license ${reason.toLowerCase().replace(/_/g, " ")}`, { reason });

function requireSigner(signer: LicenseSigner): void {
  if (!signer.canSign) throw new ApiError(503, "LICENSE_SIGNING_UNAVAILABLE", "LICENSE_PRIVATE_KEY_PATH is not configured");
}

function resolveGames(plan: PlanId, games?: string[]): string[] {
  const g = games && games.length ? games : [...PLANS[plan].games];
  if (!g.every((x) => (VALID_GAMES as readonly string[]).includes(x))) throw new ApiError(400, "VALIDATION_FAILED", "unknown game");
  return [...new Set(g)].sort();
}

async function insertSigned(
  tx: PoolClient,
  signer: LicenseSigner,
  actor: Actor,
  input: {
    machine: { id: string; machine_code: string; operator_id: string };
    plan: PlanId;
    games: string[];
    validFromMs: number;
    months: number;
    /** Explicit end (replacements keep the original period); otherwise validFrom + months. */
    expiresAtMs?: number;
    /** Replacements: keep validFrom exactly (no clamping to now) so the period is unchanged. */
    exactPeriod?: boolean;
    graceDays?: number;
    /** Bind to this code instead of machine.machine_code (identity migration / rebind). */
    machineCode?: string;
    source: "ISSUED" | "RENEWAL" | "MIGRATION" | "REBIND";
    renewedFrom?: string;
  },
): Promise<string> {
  const { rows: op } = await tx.query("SELECT id, name, active, license_customer_id FROM operators WHERE id = $1", [input.machine.operator_id]);
  if (!op[0]?.active) throw Errors.conflict("OPERATOR_INACTIVE");
  const now = Date.now();
  const validFromMs = input.exactPeriod ? input.validFromMs : Math.max(now, input.validFromMs);
  const expiresAtMs = input.expiresAtMs ?? addMonthsClamped(validFromMs, input.months);
  if (expiresAtMs <= validFromMs) throw Errors.conflict("LICENSE_PERIOD_ENDED", "no remaining validity to replace");
  const v2 = signer.formatVersion === 2;
  const graceDays = v2 ? Math.max(0, Math.min(MAX_GRACE_DAYS, input.graceDays ?? signer.defaultGraceDays)) : 0;
  const fields: SignedLicenseFields = {
    licenseId: crypto.randomUUID(),
    customerId: op[0].license_customer_id,
    machineId: input.machineCode ?? input.machine.machine_code,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    plan: input.plan,
    games: input.games,
    ...(v2 ? { formatVersion: 2 as const, validFrom: new Date(validFromMs).toISOString(), graceDays } : {}),
  };
  const signature = signer.sign(fields);
  // Same file layout as GameLicence; operatorId is an extra, unsigned convenience field.
  const file: LicenseFile = {
    licenseId: fields.licenseId,
    customerId: fields.customerId,
    customerName: op[0].name,
    operatorId: op[0].id,
    machineId: fields.machineId,
    issuedAt: fields.issuedAt,
    validFrom: new Date(validFromMs).toISOString(),
    expiresAt: fields.expiresAt,
    plan: fields.plan,
    games: fields.games,
    ...(v2 ? { formatVersion: 2, graceDays } : {}),
    signature,
  };
  await tx.query(
    `INSERT INTO licenses (id, machine_code, machine_id, operator_id, customer_id, customer_name, plan, games, issued_at,
                           valid_from, expires_at_text, expires_at, signature, license_file, source, renewed_from, created_by,
                           format_version, grace_days)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text,$11::text::timestamptz,$12,$13,$14,$15,$16,$17,$18)`,
    [
      fields.licenseId, fields.machineId, input.machine.id, op[0].id, fields.customerId, op[0].name, fields.plan, fields.games,
      fields.issuedAt, new Date(validFromMs), fields.expiresAt, signature, JSON.stringify(file, null, 2), input.source,
      input.renewedFrom ?? null, actor.type === "ADMIN" ? actor.id : null, v2 ? 2 : 1, graceDays,
    ],
  );
  const action = { ISSUED: "license.issue", RENEWAL: "license.renew", MIGRATION: "license.migrate", REBIND: "license.rebind" }[input.source];
  await writeAudit(tx, actor, action, "license", fields.licenseId, null, {
    machineId: input.machine.id, operatorId: op[0].id, machineCode: fields.machineId, plan: fields.plan, validFrom: new Date(validFromMs).toISOString(),
    expiresAt: fields.expiresAt, graceDays, formatVersion: v2 ? 2 : 1, renewedFrom: input.renewedFrom ?? null,
  });
  return fields.licenseId;
}

/** Admin: issues a new machine-bound license to the machine's operator. */
export async function issueLicense(
  pool: Pool,
  signer: LicenseSigner,
  actor: Actor,
  input: { machineId: string; plan: PlanId; games?: string[]; months: number; validFrom?: string; graceDays?: number },
): Promise<LicenseRow> {
  requireSigner(signer);
  const games = resolveGames(input.plan, input.games);
  const id = await withTransaction(pool, async (tx) => {
    const { rows } = await tx.query("SELECT id, machine_code, operator_id, status FROM machines WHERE id = $1 FOR UPDATE", [input.machineId]);
    if (!rows[0]) throw Errors.notFound("machine");
    const from = input.validFrom ? Date.parse(input.validFrom) : Date.now();
    if (!Number.isFinite(from)) throw new ApiError(400, "VALIDATION_FAILED", "validFrom");
    return insertSigned(tx, signer, actor, { machine: rows[0], plan: input.plan, games, validFromMs: from, months: input.months, graceDays: input.graceDays, source: "ISSUED" });
  });
  return getLicenseRow(pool, id);
}

/** Admin: monthly renewal. Starts when the machine's latest unrevoked license ends (or now). */
export async function renewLicense(pool: Pool, signer: LicenseSigner, actor: Actor, licenseId: string, months = 1): Promise<LicenseRow> {
  requireSigner(signer);
  const id = await withTransaction(pool, async (tx) => {
    const { rows: l } = await tx.query("SELECT machine_id, plan, games, grace_days FROM licenses WHERE id = $1", [licenseId]);
    if (!l[0]) throw Errors.notFound("license");
    if (!l[0].machine_id) throw Errors.conflict("LICENSE_UNLINKED", "register the machine before renewing");
    const { rows: m } = await tx.query("SELECT id, machine_code, operator_id FROM machines WHERE id = $1 FOR UPDATE", [l[0].machine_id]);
    const { rows: latest } = await tx.query(
      "SELECT max(expires_at) AS until FROM licenses WHERE machine_id = $1 AND operator_id = $2 AND revoked_at IS NULL",
      [m[0].id, m[0].operator_id],
    );
    const base = latest[0].until ? (latest[0].until as Date).getTime() : Date.now();
    const plan = (l[0].plan in PLANS ? l[0].plan : "STANDARD") as PlanId;
    return insertSigned(tx, signer, actor, {
      machine: m[0], plan, games: resolveGames(plan, l[0].games), validFromMs: base, months, graceDays: Number(l[0].grace_days ?? 0) || undefined,
      source: "RENEWAL", renewedFrom: licenseId,
    });
  });
  return getLicenseRow(pool, id);
}

/** Admin: permanent revocation. Drops the terminal if it has no other valid license. */
export async function revokeLicense(pool: Pool, hub: RealtimeHub, actor: Actor, licenseId: string, reason: string): Promise<LicenseRow> {
  const machineId = await withTransaction(pool, async (tx) => {
    const { rows } = await tx.query("SELECT machine_id, revoked_at FROM licenses WHERE id = $1 FOR UPDATE", [licenseId]);
    if (!rows[0]) throw Errors.notFound("license");
    if (rows[0].revoked_at) throw Errors.conflict("LICENSE_ALREADY_REVOKED");
    await tx.query("UPDATE licenses SET revoked_at = now(), revoked_reason = $2 WHERE id = $1", [licenseId, reason]);
    await writeAudit(tx, actor, "license.revoke", "license", licenseId, null, { reason });
    return rows[0].machine_id as string | null;
  });
  if (machineId && !(await machineLicenseState(pool, machineId)).valid) hub.disconnectMachine(machineId, "LICENSE_INVALID");
  return getLicenseRow(pool, licenseId);
}

/** Links unlinked (legacy) licenses for a machine code to the registered machine and its operator. */
export async function linkLicensesToMachine(db: Db, machine: { id: string; machineCode: string; operatorId: string }): Promise<number> {
  const { rowCount } = await db.query(
    "UPDATE licenses SET machine_id = $1, operator_id = $3 WHERE machine_code = $2 AND machine_id IS NULL AND revoked_at IS NULL",
    [machine.id, machine.machineCode, machine.operatorId],
  );
  return rowCount ?? 0;
}

export interface ImportOutcome {
  licenseId: string | null;
  result: "IMPORTED" | "ALREADY_PRESENT" | "INVALID";
  error?: string;
  linked?: boolean;
}

/**
 * Registers an existing signed .license file (GameLicence, the offline generator or this backend).
 * Signature is verified with the desktop public key; signed fields are stored byte-exact.
 * Idempotent: the same licenseId + signature is reported as ALREADY_PRESENT.
 */
export async function importLicense(
  db: Db,
  signer: LicenseSigner,
  actor: Actor,
  raw: string,
  opts: { source?: "LEGACY_FILE" | "LEGACY_ORDER"; legacyOrderId?: string } = {},
): Promise<ImportOutcome> {
  const l = parseLicenseFile(raw);
  if (!l) return { licenseId: null, result: "INVALID", error: "MALFORMED" };
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(l.licenseId)) return { licenseId: l.licenseId, result: "INVALID", error: "LICENSE_ID_NOT_UUID" };
  if (!signer.verify(l)) return { licenseId: l.licenseId, result: "INVALID", error: "INVALID_SIGNATURE" };
  const code = normalizeMachineId(l.machineId);
  if (!/^[A-F0-9]{12}$/.test(code)) return { licenseId: l.licenseId, result: "INVALID", error: "BAD_MACHINE_ID" };
  const issued = Date.parse(l.issuedAt);
  const expires = Date.parse(l.expiresAt);
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > expires) return { licenseId: l.licenseId, result: "INVALID", error: "BAD_DATES" };
  const validFrom = typeof l.validFrom === "string" && Number.isFinite(Date.parse(l.validFrom)) ? new Date(l.validFrom) : new Date(issued);

  const { rows: existing } = await db.query("SELECT signature FROM licenses WHERE id = $1", [l.licenseId]);
  if (existing[0]) {
    return existing[0].signature === l.signature
      ? { licenseId: l.licenseId, result: "ALREADY_PRESENT" }
      : { licenseId: l.licenseId, result: "INVALID", error: "LICENSE_ID_CONFLICT" };
  }
  const { rows: m } = await db.query("SELECT id, operator_id FROM machines WHERE machine_code = $1", [code]);
  await db.query(
    `INSERT INTO licenses (id, machine_code, machine_id, operator_id, customer_id, customer_name, plan, games, issued_at,
                           valid_from, expires_at_text, expires_at, signature, license_file, source, legacy_order_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text,$11::text::timestamptz,$12,$13,$14,$15)`,
    [
      l.licenseId, code, m[0]?.id ?? null, m[0]?.operator_id ?? null, l.customerId, typeof l.customerName === "string" ? l.customerName : "",
      l.plan, l.games, l.issuedAt, validFrom, l.expiresAt, l.signature, raw, opts.source ?? "LEGACY_FILE", opts.legacyOrderId ?? null,
    ],
  );
  await writeAudit(db, actor, "license.import", "license", l.licenseId, null, { source: opts.source ?? "LEGACY_FILE", machineCode: code, linked: !!m[0] });
  return { licenseId: l.licenseId, result: "IMPORTED", linked: !!m[0] };
}

/**
 * Terminal: first-time activation with the machine's installed license instead of a manual code.
 * Allowed once per license, only for a PENDING machine whose current license is this one.
 * Re-provisioning an ACTIVE or DISABLED machine still needs an admin/operator activation code.
 */
export async function activateWithLicense(
  pool: Pool,
  signer: LicenseSigner,
  input: { machineCode: string; legacyMachineCode?: string; license: string },
): Promise<{ terminalId: string; terminalSecret: string; machineName: string }> {
  const fail = (code: string, message?: string) => new ApiError(401, code, message);
  const l = parseLicenseFile(input.license);
  if (!l || !signer.verify(l)) throw fail("LICENSE_ACTIVATION_INVALID", "license file invalid");
  // Exact match against the stable ID, or the legacy fingerprint for licenses issued before v2.
  const code = normalizeMachineId(l.machineId);
  const claimed = [input.machineCode, input.legacyMachineCode].filter((c): c is string => !!c).map(normalizeMachineId);
  if (!claimed.includes(code)) throw fail("LICENSE_ACTIVATION_INVALID", "license is bound to a different machine");
  const secret = randomToken("ts");
  return withTransaction(pool, async (tx) => {
    const { rows } = await tx.query(
      `SELECT l.signature, l.activated_at, m.id AS machine_id, m.name, m.status, m.machine_code
         FROM licenses l JOIN machines m ON m.id = l.machine_id
        WHERE l.id = $1 FOR UPDATE OF l, m`,
      [l.licenseId],
    );
    const r = rows[0];
    if (!r || r.signature !== l.signature || r.machine_code !== code) throw fail("LICENSE_ACTIVATION_INVALID", "license not registered for this machine");
    const state = await machineLicenseState(tx, r.machine_id);
    if (!state.valid) throw licenseInvalid(state.reason);
    if (r.status !== "PENDING" || r.activated_at) throw new ApiError(409, "ACTIVATION_CODE_REQUIRED", "this machine needs an activation code from the operator dashboard");
    await tx.query("UPDATE licenses SET activated_at = now() WHERE id = $1", [l.licenseId]);
    await tx.query(
      `UPDATE machines SET status = 'ACTIVE', terminal_secret_hash = $2, secret_version = secret_version + 1,
              activated_at = now(), disabled_at = NULL WHERE id = $1`,
      [r.machine_id, sha256(secret)],
    );
    await writeAudit(tx, { type: "TERMINAL", id: r.machine_id }, "machine.activate.license", "machine", r.machine_id, { status: r.status }, { status: "ACTIVE", licenseId: l.licenseId });
    return { terminalId: r.machine_id as string, terminalSecret: secret, machineName: r.name as string };
  });
}

/** Terminal: the license file it should have installed (current, else the newest unrevoked one). */
export async function currentLicenseFile(pool: Pool, machineId: string): Promise<{ licenseId: string; expiresAt: string; content: string } | null> {
  const { rows } = await pool.query(
    `SELECT l.id, l.expires_at, l.license_file FROM licenses l JOIN machines m ON m.id = l.machine_id
      WHERE l.machine_id = $1 AND l.operator_id = m.operator_id AND l.revoked_at IS NULL
        AND l.machine_code = m.machine_code AND l.expires_at + make_interval(days => l.grace_days) > now()
      ORDER BY l.expires_at DESC LIMIT 1`,
    [machineId],
  );
  return rows[0] ? { licenseId: rows[0].id, expiresAt: (rows[0].expires_at as Date).toISOString(), content: rows[0].license_file } : null;
}

// ---------- Machine identity (stable machine ID v2) ----------

const MACHINE_CODE_RE = /^[A-F0-9]{12}$/;
const codeOf = (v: string) => normalizeMachineId(v).replace(/[^A-Z0-9]/g, "");

interface MachineForUpdate {
  id: string;
  name: string;
  machine_code: string;
  operator_id: string;
  status: string;
  identity_version: number;
  legacy_machine_code: string | null;
}

async function lockMachine(tx: PoolClient, machineId: string): Promise<MachineForUpdate> {
  const { rows } = await tx.query(
    "SELECT id, name, machine_code, operator_id, status, identity_version, legacy_machine_code FROM machines WHERE id = $1 FOR UPDATE",
    [machineId],
  );
  if (!rows[0]) throw Errors.notFound("machine");
  return rows[0] as MachineForUpdate;
}

async function assertCodeFree(tx: PoolClient, code: string, machineId: string): Promise<void> {
  const { rows } = await tx.query(
    "SELECT id FROM machines WHERE (machine_code = $1 OR legacy_machine_code = $1) AND id <> $2 LIMIT 1",
    [code, machineId],
  );
  if (rows[0]) throw Errors.conflict("MACHINE_CODE_IN_USE", "that machine ID belongs to another machine");
}

/**
 * Re-issues every unrevoked license of the machine that still has validity (current, in grace or
 * scheduled) bound to `newCode`, keeping each one's period, plan, games and grace; the originals
 * are revoked. Nothing is extended: replacements end exactly when the originals did.
 */
async function replaceLicenses(
  tx: PoolClient,
  signer: LicenseSigner,
  actor: Actor,
  machine: MachineForUpdate,
  newCode: string,
  source: "MIGRATION" | "REBIND",
  reason: string,
): Promise<{ revoked: string[]; replacements: string[] }> {
  const { rows } = await tx.query(
    `SELECT id, plan, games, valid_from, expires_at, grace_days FROM licenses
      WHERE machine_id = $1 AND operator_id = $2 AND revoked_at IS NULL
        AND expires_at + make_interval(days => grace_days) > now()
      ORDER BY valid_from`,
    [machine.id, machine.operator_id],
  );
  if (rows.length && !signer.canSign) throw new ApiError(503, "LICENSE_SIGNING_UNAVAILABLE", "LICENSE_PRIVATE_KEY_PATH is not configured");
  const revoked: string[] = [];
  const replacements: string[] = [];
  for (const l of rows) {
    const plan = (l.plan in PLANS ? l.plan : "STANDARD") as PlanId;
    const expiresAtMs = (l.expires_at as Date).getTime();
    const why = `${source.toLowerCase()}: ${reason}`.slice(0, 300);
    // A license already past expiry (in grace) is replaced only if the new format keeps that grace;
    // otherwise a rebind still revokes it (it must not stay usable under the old machine ID).
    if (expiresAtMs <= Date.now() && (signer.formatVersion !== 2 || Number(l.grace_days) === 0)) {
      if (source === "REBIND") {
        await tx.query("UPDATE licenses SET revoked_at = now(), revoked_reason = $2 WHERE id = $1", [l.id, why]);
        await writeAudit(tx, actor, "license.revoke", "license", l.id, null, { reason: why, replacedBy: null });
        revoked.push(l.id);
      }
      continue;
    }
    const replacement = await insertSigned(tx, signer, actor, {
      machine: { id: machine.id, machine_code: newCode, operator_id: machine.operator_id },
      machineCode: newCode,
      plan,
      games: resolveGames(plan, l.games),
      validFromMs: (l.valid_from as Date).getTime(),
      months: 1,
      expiresAtMs,
      exactPeriod: true,
      graceDays: Number(l.grace_days),
      source,
      renewedFrom: l.id,
    });
    await tx.query("UPDATE licenses SET revoked_at = now(), revoked_reason = $2 WHERE id = $1", [l.id, why]);
    await writeAudit(tx, actor, "license.revoke", "license", l.id, null, { reason: why, replacedBy: replacement });
    revoked.push(l.id);
    replacements.push(replacement);
  }
  return { revoked, replacements };
}

export type IdentityMigrationResult = { result: "CURRENT" | "MIGRATED"; machineCode: string; replacementLicenseIds: string[] };

/**
 * Terminal (authenticated by its own credentials): moves the machine from the legacy fingerprint
 * to the stable ID. Allowed only while the machine is still on identity v1 and the terminal still
 * reproduces the registered legacy code; afterwards any change needs an admin rebind. Licenses are
 * re-issued for the remaining period; terminal account, wallets and history are unchanged.
 */
export async function migrateMachineIdentity(
  pool: Pool,
  signer: LicenseSigner,
  machineId: string,
  input: { machineCode: string; legacyMachineCode?: string },
): Promise<IdentityMigrationResult> {
  const stable = codeOf(input.machineCode);
  const legacy = input.legacyMachineCode ? codeOf(input.legacyMachineCode) : null;
  if (!MACHINE_CODE_RE.test(stable) || (legacy !== null && !MACHINE_CODE_RE.test(legacy))) throw new ApiError(400, "VALIDATION_FAILED", "machine ID format");
  const actor: Actor = { type: "TERMINAL", id: machineId };
  return withTransaction(pool, async (tx) => {
    const m = await lockMachine(tx, machineId);
    if (m.machine_code === stable) {
      if (m.identity_version !== 2) {
        await tx.query("UPDATE machines SET identity_version = 2 WHERE id = $1", [m.id]);
        await writeAudit(tx, actor, "machine.identity.confirm", "machine", m.id, { identityVersion: m.identity_version }, { identityVersion: 2 });
      }
      return { result: "CURRENT", machineCode: stable, replacementLicenseIds: [] };
    }
    if (m.identity_version === 2) throw Errors.conflict("MACHINE_IDENTITY_MISMATCH", "machine ID changed; an administrator must rebind this machine");
    if (!legacy || legacy !== m.machine_code) throw Errors.conflict("LEGACY_IDENTITY_MISMATCH", "this terminal no longer matches its registered machine ID; an administrator must rebind it");
    await assertCodeFree(tx, stable, m.id);
    const reason = "migrated to stable machine ID";
    const { revoked, replacements } = await replaceLicenses(tx, signer, actor, m, stable, "MIGRATION", reason);
    await tx.query(
      `UPDATE machines SET machine_code = $2, legacy_machine_code = $3, identity_version = 2, identity_migrated_at = now() WHERE id = $1`,
      [m.id, stable, m.machine_code],
    );
    await tx.query(
      `INSERT INTO machine_identity_changes (machine_id, kind, old_machine_code, new_machine_code, reason, revoked_license_ids, replacement_license_ids, actor_type, actor_id)
       VALUES ($1, 'MIGRATION', $2, $3, $4, $5, $6, 'TERMINAL', $1)`,
      [m.id, m.machine_code, stable, reason, revoked, replacements],
    );
    await writeAudit(tx, actor, "machine.identity.migrate", "machine", m.id, { machineCode: m.machine_code, identityVersion: 1 }, {
      machineCode: stable, identityVersion: 2, revokedLicenses: revoked, replacementLicenses: replacements,
    });
    return { result: "MIGRATED", machineCode: stable, replacementLicenseIds: replacements };
  });
}

/**
 * Admin: binds the machine record to a new machine ID (OS reinstall, replaced PC, failed
 * migration). Revokes the old licenses and terminal credentials, issues replacements for the
 * remaining period bound to the new ID, and puts the machine back to PENDING (DISABLED stays
 * DISABLED) so it must be activated again. Machine account, wallets and history are kept.
 */
export async function rebindMachine(
  pool: Pool,
  signer: LicenseSigner,
  hub: RealtimeHub,
  actor: Actor,
  machineId: string,
  input: { newMachineCode: string; reason: string; confirmName: string },
): Promise<{ machineId: string; oldMachineCode: string; newMachineCode: string; revokedLicenseIds: string[]; replacementLicenseIds: string[] }> {
  if (actor.type !== "ADMIN") throw Errors.forbidden();
  const newCode = codeOf(input.newMachineCode);
  if (!MACHINE_CODE_RE.test(newCode)) throw new ApiError(400, "VALIDATION_FAILED", "newMachineCode must be the 12-character machine ID");
  const reason = input.reason.trim();
  const out = await withTransaction(pool, async (tx) => {
    const m = await lockMachine(tx, machineId);
    if (input.confirmName.trim() !== m.name) throw new ApiError(400, "CONFIRMATION_MISMATCH", "type the machine name exactly to confirm");
    if (newCode === m.machine_code) throw Errors.conflict("MACHINE_CODE_UNCHANGED", "the machine already has this ID");
    await assertCodeFree(tx, newCode, m.id);
    const { revoked, replacements } = await replaceLicenses(tx, signer, actor, m, newCode, "REBIND", reason);
    await tx.query(
      `UPDATE machines SET machine_code = $2, legacy_machine_code = NULL, identity_version = 2, identity_migrated_at = COALESCE(identity_migrated_at, now()),
              status = CASE WHEN status = 'DISABLED' THEN 'DISABLED' ELSE 'PENDING' END,
              terminal_secret_hash = NULL, secret_version = secret_version + 1
        WHERE id = $1`,
      [m.id, newCode],
    );
    await tx.query("UPDATE machine_activation_codes SET revoked_at = now() WHERE machine_id = $1 AND used_at IS NULL AND revoked_at IS NULL", [m.id]);
    await tx.query("UPDATE player_sessions SET ended_at = now(), end_reason = 'DISABLED' WHERE machine_id = $1 AND ended_at IS NULL", [m.id]);
    await tx.query(
      `INSERT INTO machine_identity_changes (machine_id, kind, old_machine_code, new_machine_code, reason, revoked_license_ids, replacement_license_ids, actor_type, actor_id)
       VALUES ($1, 'REBIND', $2, $3, $4, $5, $6, $7, $8)`,
      [m.id, m.machine_code, newCode, reason, revoked, replacements, actor.type, actor.id],
    );
    await writeAudit(tx, actor, "machine.rebind", "machine", m.id, { machineCode: m.machine_code, status: m.status, identityVersion: m.identity_version }, {
      machineCode: newCode, credentialsRevoked: true, reason, revokedLicenses: revoked, replacementLicenses: replacements,
    });
    return { machineId: m.id, oldMachineCode: m.machine_code, newMachineCode: newCode, revokedLicenseIds: revoked, replacementLicenseIds: replacements };
  });
  hub.disconnectMachine(machineId, "CREDENTIALS_ROTATED");
  return out;
}

export async function listIdentityChanges(pool: Pool, machineId: string) {
  const { rows } = await pool.query(
    `SELECT id, kind, old_machine_code, new_machine_code, reason, revoked_license_ids, replacement_license_ids, actor_type, actor_id, created_at
       FROM machine_identity_changes WHERE machine_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [machineId],
  );
  return rows.map((r) => ({
    id: r.id as string,
    kind: r.kind as "MIGRATION" | "REBIND",
    oldMachineCode: r.old_machine_code as string,
    newMachineCode: r.new_machine_code as string,
    reason: r.reason as string,
    revokedLicenseIds: r.revoked_license_ids as string[],
    replacementLicenseIds: r.replacement_license_ids as string[],
    actorType: r.actor_type as string,
    createdAt: (r.created_at as Date).toISOString(),
  }));
}
