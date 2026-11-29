import { writeAudit, type Actor } from "../audit.js";
import { generateActivationCode, normalizeActivationCode, randomToken, safeEqualHex, sha256 } from "../auth/crypto.js";
import type { Pool } from "../db/pool.js";
import { withTransaction } from "../db/tx.js";
import { ApiError, Errors } from "../http/errors.js";
import type { RealtimeHub } from "../realtime/hub.js";
import { linkLicensesToMachine } from "../licensing/service.js";

export const ACTIVATION_CODE_TTL_HOURS = 24;

export interface MachineRow {
  id: string;
  machineCode: string;
  name: string;
  operatorId: string;
  status: "PENDING" | "ACTIVE" | "DISABLED";
  isOnline: boolean;
  activatedAt: string | null;
  lastSeenAt: string | null;
  disabledAt: string | null;
  createdAt: string;
  /** 1 = legacy hardware fingerprint, 2 = stable OS machine ID. */
  identityVersion: number;
  identityMigratedAt: string | null;
}

const SELECT_MACHINE = `SELECT id, machine_code, name, operator_id, status, is_online, activated_at, last_seen_at, disabled_at, created_at,
       identity_version, identity_migrated_at FROM machines`;

function toMachine(r: Record<string, unknown>): MachineRow {
  const iso = (v: unknown) => (v ? (v as Date).toISOString() : null);
  return {
    id: r.id as string,
    machineCode: r.machine_code as string,
    name: r.name as string,
    operatorId: r.operator_id as string,
    status: r.status as MachineRow["status"],
    isOnline: r.is_online as boolean,
    activatedAt: iso(r.activated_at),
    lastSeenAt: iso(r.last_seen_at),
    disabledAt: iso(r.disabled_at),
    createdAt: iso(r.created_at) as string,
    identityVersion: Number(r.identity_version ?? 1),
    identityMigratedAt: iso(r.identity_migrated_at),
  };
}

/** Machine code = the existing license machine ID (normalized like the desktop license). */
export function normalizeMachineCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export async function listMachines(pool: Pool, operatorId: string | null): Promise<MachineRow[]> {
  const { rows } = operatorId
    ? await pool.query(`${SELECT_MACHINE} WHERE operator_id = $1 ORDER BY name`, [operatorId])
    : await pool.query(`${SELECT_MACHINE} ORDER BY name`);
  return rows.map(toMachine);
}

export async function getMachine(pool: Pool, id: string, operatorId: string | null): Promise<MachineRow> {
  const { rows } = await pool.query(`${SELECT_MACHINE} WHERE id = $1`, [id]);
  if (!rows[0] || (operatorId && rows[0].operator_id !== operatorId)) throw Errors.notFound("machine");
  return toMachine(rows[0]);
}

async function assertOperatorActive(pool: Pool, operatorId: string): Promise<void> {
  const { rows } = await pool.query("SELECT active FROM operators WHERE id = $1", [operatorId]);
  if (!rows[0]) throw Errors.notFound("operator");
  if (!rows[0].active) throw Errors.conflict("OPERATOR_INACTIVE");
}

export async function registerMachine(
  pool: Pool,
  actor: Actor,
  input: { machineCode: string; name: string; operatorId: string },
): Promise<MachineRow> {
  await assertOperatorActive(pool, input.operatorId);
  const code = normalizeMachineCode(input.machineCode);
  // Same format as electron/license/machineId.ts: 12 hex chars (display form XXXX-XXXX-XXXX).
  if (!/^[A-F0-9]{12}$/.test(code)) throw new ApiError(400, "VALIDATION_FAILED", "machineCode must be the 12-character license machine ID");
  return withTransaction(pool, async (tx) => {
    const { rowCount: usedAsLegacy } = await tx.query("SELECT 1 FROM machines WHERE legacy_machine_code = $1", [code]);
    if (usedAsLegacy) throw Errors.conflict("MACHINE_EXISTS", "machine already registered (previous machine ID)");
    const { rows } = await tx.query(
      `INSERT INTO machines (machine_code, name, operator_id) VALUES ($1, $2, $3)
       ON CONFLICT (machine_code) DO NOTHING RETURNING id`,
      [code, input.name.trim(), input.operatorId],
    );
    if (!rows[0]) throw Errors.conflict("MACHINE_EXISTS", "machine already registered");
    // Sprint 9B: attach any previously imported (legacy) licenses for this machine ID.
    const linked = await linkLicensesToMachine(tx, { id: rows[0].id, machineCode: code, operatorId: input.operatorId });
    await writeAudit(tx, actor, "machine.register", "machine", rows[0].id, null, { ...input, machineCode: code, linkedLicenses: linked });
    const { rows: m } = await tx.query(`${SELECT_MACHINE} WHERE id = $1`, [rows[0].id]);
    return toMachine(m[0]);
  });
}

/** Admin: rename or reassign to another operator. */
export async function updateMachine(
  pool: Pool,
  actor: Actor,
  id: string,
  patch: { name?: string; operatorId?: string },
): Promise<MachineRow> {
  if (patch.operatorId) await assertOperatorActive(pool, patch.operatorId);
  return withTransaction(pool, async (tx) => {
    const { rows } = await tx.query(`${SELECT_MACHINE} WHERE id = $1 FOR UPDATE`, [id]);
    if (!rows[0]) throw Errors.notFound("machine");
    const before = toMachine(rows[0]);
    await tx.query("UPDATE machines SET name = COALESCE($2, name), operator_id = COALESCE($3, operator_id) WHERE id = $1", [
      id,
      patch.name?.trim() ?? null,
      patch.operatorId ?? null,
    ]);
    if (patch.operatorId && patch.operatorId !== before.operatorId) {
      // Player sessions are operator-scoped: end any session on a reassigned machine.
      await tx.query("UPDATE player_sessions SET ended_at = now(), end_reason = 'DISABLED' WHERE machine_id = $1 AND ended_at IS NULL", [id]);
    }
    const { rows: after } = await tx.query(`${SELECT_MACHINE} WHERE id = $1`, [id]);
    await writeAudit(tx, actor, "machine.update", "machine", id, before, toMachine(after[0]));
    return toMachine(after[0]);
  });
}

/** Admin: issues a one-time activation code (replaces any unused code). Works for PENDING, ACTIVE (re-provision) or DISABLED (re-enable). */
export async function issueActivationCode(
  pool: Pool,
  actor: Actor,
  machineId: string,
): Promise<{ activationCode: string; expiresAt: string }> {
  const code = generateActivationCode();
  return withTransaction(pool, async (tx) => {
    const { rowCount } = await tx.query("SELECT 1 FROM machines WHERE id = $1 FOR UPDATE", [machineId]);
    if (!rowCount) throw Errors.notFound("machine");
    await tx.query(
      "UPDATE machine_activation_codes SET revoked_at = now() WHERE machine_id = $1 AND used_at IS NULL AND revoked_at IS NULL",
      [machineId],
    );
    const { rows } = await tx.query(
      `INSERT INTO machine_activation_codes (machine_id, code_hash, expires_at, created_by)
       VALUES ($1, $2, now() + make_interval(hours => $3), $4) RETURNING expires_at`,
      [machineId, sha256(normalizeActivationCode(code)), ACTIVATION_CODE_TTL_HOURS, actor.type === "SYSTEM" ? null : actor.id],
    );
    await writeAudit(tx, actor, "machine.activation_code.issue", "machine", machineId);
    return { activationCode: code, expiresAt: (rows[0].expires_at as Date).toISOString() };
  });
}

export async function revokeActivationCodes(pool: Pool, actor: Actor, machineId: string): Promise<number> {
  const { rowCount } = await pool.query(
    "UPDATE machine_activation_codes SET revoked_at = now() WHERE machine_id = $1 AND used_at IS NULL AND revoked_at IS NULL",
    [machineId],
  );
  await writeAudit(pool, actor, "machine.activation_code.revoke", "machine", machineId);
  return rowCount ?? 0;
}

/**
 * Terminal: consumes a valid activation code, rotates the terminal secret,
 * marks the machine ACTIVE. The secret is returned once and only its hash is stored.
 */
export async function activateTerminal(
  pool: Pool,
  hub: RealtimeHub,
  input: { machineCode: string; legacyMachineCode?: string; activationCode: string },
): Promise<{ terminalId: string; terminalSecret: string; machineName: string }> {
  const machineCode = normalizeMachineCode(input.machineCode);
  // Terminals on the stable machine ID also send their legacy fingerprint so a machine registered
  // before identity v2 can still be activated; the activation code remains the credential.
  const legacyCode = input.legacyMachineCode ? normalizeMachineCode(input.legacyMachineCode) : null;
  const codeHash = sha256(normalizeActivationCode(input.activationCode));
  const secret = randomToken("ts");
  const invalid = () => new ApiError(401, "ACTIVATION_INVALID", "activation code invalid or expired");

  const result = await withTransaction(pool, async (tx) => {
    const { rows } = await tx.query(
      `SELECT m.id, m.name, m.status, c.id AS code_id, c.code_hash, c.expires_at
         FROM machines m
         JOIN machine_activation_codes c ON c.machine_id = m.id AND c.used_at IS NULL AND c.revoked_at IS NULL
        WHERE m.machine_code = $1 OR (m.identity_version = 1 AND $2::text IS NOT NULL AND m.machine_code = $2::text)
        ORDER BY (m.machine_code = $1) DESC
        LIMIT 1
        FOR UPDATE OF m, c`,
      [machineCode, legacyCode],
    );
    const r = rows[0];
    if (!r || !safeEqualHex(r.code_hash, codeHash) || (r.expires_at as Date).getTime() <= Date.now()) throw invalid();

    await tx.query("UPDATE machine_activation_codes SET used_at = now() WHERE id = $1", [r.code_id]);
    await tx.query(
      `UPDATE machines SET status = 'ACTIVE', terminal_secret_hash = $2, secret_version = secret_version + 1,
              activated_at = now(), disabled_at = NULL WHERE id = $1`,
      [r.id, sha256(secret)],
    );
    await writeAudit(tx, { type: "TERMINAL", id: r.id }, "machine.activate", "machine", r.id, { status: r.status }, { status: "ACTIVE" });
    return { terminalId: r.id as string, machineName: r.name as string, wasActive: r.status === "ACTIVE" };
  });

  if (result.wasActive) hub.disconnectMachine(result.terminalId, "CREDENTIALS_ROTATED");
  return { terminalId: result.terminalId, terminalSecret: secret, machineName: result.machineName };
}

/** Terminal: exchanges its secret for a short-lived token's claims (machine must be ACTIVE). */
export async function verifyTerminalSecret(
  pool: Pool,
  terminalId: string,
  terminalSecret: string,
): Promise<{ machineId: string; secretVersion: number }> {
  const { rows } = await pool.query(
    "SELECT id, status, terminal_secret_hash, secret_version FROM machines WHERE id = $1",
    [terminalId],
  );
  const m = rows[0];
  const hash = sha256(terminalSecret);
  if (!m || !m.terminal_secret_hash || !safeEqualHex(m.terminal_secret_hash, hash)) throw Errors.invalidCredentials();
  if (m.status !== "ACTIVE") throw new ApiError(403, "TERMINAL_DISABLED");
  await pool.query("UPDATE machines SET last_seen_at = now() WHERE id = $1", [m.id]);
  return { machineId: m.id, secretVersion: m.secret_version };
}

/** Admin: revokes a machine. Clears its secret, invalidates tokens, ends player sessions, drops sockets. */
export async function revokeMachine(pool: Pool, hub: RealtimeHub, actor: Actor, machineId: string): Promise<MachineRow> {
  const row = await withTransaction(pool, async (tx) => {
    const { rows } = await tx.query(`${SELECT_MACHINE} WHERE id = $1 FOR UPDATE`, [machineId]);
    if (!rows[0]) throw Errors.notFound("machine");
    await tx.query(
      `UPDATE machines SET status = 'DISABLED', terminal_secret_hash = NULL, secret_version = secret_version + 1,
              disabled_at = now() WHERE id = $1`,
      [machineId],
    );
    await tx.query(
      "UPDATE machine_activation_codes SET revoked_at = now() WHERE machine_id = $1 AND used_at IS NULL AND revoked_at IS NULL",
      [machineId],
    );
    await tx.query(
      "UPDATE player_sessions SET ended_at = now(), end_reason = 'DISABLED' WHERE machine_id = $1 AND ended_at IS NULL",
      [machineId],
    );
    await writeAudit(tx, actor, "machine.revoke", "machine", machineId, { status: rows[0].status }, { status: "DISABLED" });
    const { rows: after } = await tx.query(`${SELECT_MACHINE} WHERE id = $1`, [machineId]);
    return toMachine(after[0]);
  });
  hub.disconnectMachine(machineId, "TERMINAL_DISABLED");
  return row;
}
