import { writeAudit, type Actor } from "../audit.js";
import { dummyVerify, hashSecret, randomToken, sha256, verifySecret } from "../auth/crypto.js";
import type { Pool, PoolClient } from "../db/pool.js";
import { withTransaction } from "../db/tx.js";
import { ApiError, Errors } from "../http/errors.js";
import type { RealtimeHub } from "../realtime/hub.js";
import { ensureWallet } from "../wallet/wallet.js";
import type { PlayerInfo, SessionEndReason } from "../../../shared/protocol/index.js";

export const MAX_FAILED_PIN_ATTEMPTS = 5;
export const PIN_LOCK_MINUTES = 15;
export const PIN_PATTERN = /^\d{4,8}$/;

export interface PlayerSession {
  sessionId: string;
  player: PlayerInfo;
  machineId: string;
}

// ---------- Player management (operator/admin) ----------

export async function createPlayer(
  pool: Pool,
  actor: Actor,
  input: { playerCode: string; displayName: string; pin: string; operatorId: string },
): Promise<{ id: string; playerCode: string; displayName: string; operatorId: string }> {
  if (!PIN_PATTERN.test(input.pin)) throw new ApiError(400, "VALIDATION_FAILED", "PIN must be 4–8 digits");
  const code = input.playerCode.trim().toUpperCase();
  const pinHash = await hashSecret(input.pin);
  return withTransaction(pool, async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO players (player_code, display_name, operator_id, pin_hash) VALUES ($1, $2, $3, $4)
       ON CONFLICT (player_code) DO NOTHING RETURNING id`,
      [code, input.displayName.trim(), input.operatorId, pinHash],
    );
    if (!rows[0]) throw Errors.conflict("PLAYER_EXISTS", "player code already used");
    await ensureWallet(tx, rows[0].id);
    await writeAudit(tx, actor, "player.create", "player", rows[0].id, null, { playerCode: code, displayName: input.displayName });
    return { id: rows[0].id, playerCode: code, displayName: input.displayName.trim(), operatorId: input.operatorId };
  });
}

export async function listPlayers(pool: Pool, operatorId: string | null) {
  const sql = `SELECT p.id, p.player_code, p.display_name, p.operator_id, p.active, p.locked_until, p.created_at,
                      COALESCE(w.balance, 0) AS balance
                 FROM players p LEFT JOIN wallet_accounts w ON w.player_id = p.id
                ${operatorId ? "WHERE p.operator_id = $1" : ""} ORDER BY p.player_code`;
  const { rows } = await pool.query(sql, operatorId ? [operatorId] : []);
  return rows.map((r) => ({
    id: r.id,
    playerCode: r.player_code,
    displayName: r.display_name,
    operatorId: r.operator_id,
    active: r.active,
    lockedUntil: r.locked_until ? (r.locked_until as Date).toISOString() : null,
    balance: r.balance,
    createdAt: (r.created_at as Date).toISOString(),
  }));
}

async function loadScopedPlayer(db: Pool | PoolClient, playerId: string, operatorId: string | null) {
  const { rows } = await db.query("SELECT id, operator_id, active FROM players WHERE id = $1", [playerId]);
  if (!rows[0] || (operatorId && rows[0].operator_id !== operatorId)) throw Errors.notFound("player");
  return rows[0];
}

/** Operator/admin: update name, active flag, PIN (resets lockout), or unlock. Deactivation ends the session. */
export async function updatePlayer(
  pool: Pool,
  hub: RealtimeHub,
  actor: Actor,
  playerId: string,
  operatorScope: string | null,
  patch: { displayName?: string; active?: boolean; pin?: string; unlock?: boolean },
): Promise<void> {
  if (patch.pin !== undefined && !PIN_PATTERN.test(patch.pin)) throw new ApiError(400, "VALIDATION_FAILED", "PIN must be 4–8 digits");
  const pinHash = patch.pin !== undefined ? await hashSecret(patch.pin) : null;
  const ended = await withTransaction(pool, async (tx) => {
    await loadScopedPlayer(tx, playerId, operatorScope);
    await tx.query(
      `UPDATE players SET display_name = COALESCE($2, display_name), active = COALESCE($3, active),
              pin_hash = COALESCE($4, pin_hash),
              failed_pin_attempts = CASE WHEN $4::text IS NOT NULL OR $5 THEN 0 ELSE failed_pin_attempts END,
              locked_until = CASE WHEN $4::text IS NOT NULL OR $5 THEN NULL ELSE locked_until END
        WHERE id = $1`,
      [playerId, patch.displayName?.trim() ?? null, patch.active ?? null, pinHash, patch.unlock === true],
    );
    let endedMachines: string[] = [];
    if (patch.active === false || pinHash) {
      endedMachines = await endSessions(tx, "player_id = $1", [playerId], "DISABLED");
    }
    const { pin: _omit, ...auditable } = patch;
    await writeAudit(tx, actor, "player.update", "player", playerId, null, { ...auditable, pinChanged: pinHash !== null });
    return endedMachines;
  });
  for (const m of ended) hub.playerSessionEnded(m, "DISABLED");
}

// ---------- Sessions ----------

async function endSessions(tx: PoolClient, where: string, params: unknown[], reason: SessionEndReason): Promise<string[]> {
  const { rows } = await tx.query(
    `UPDATE player_sessions SET ended_at = now(), end_reason = '${reason}'
      WHERE ended_at IS NULL AND ${where} RETURNING machine_id`,
    params,
  );
  return rows.map((r) => r.machine_id as string);
}

/**
 * Terminal: player code + PIN login. Player must belong to the machine's operator.
 * Ends the player's other session (LOGGED_IN_ELSEWHERE) and any other player's session on this terminal (REPLACED).
 * 5 wrong PINs lock the player for 15 minutes.
 */
export async function loginPlayer(
  pool: Pool,
  hub: RealtimeHub,
  machine: { machineId: string; operatorId: string },
  input: { playerCode: string; pin: string },
): Promise<{ sessionToken: string; player: PlayerInfo; balance: number }> {
  const code = input.playerCode.trim().toUpperCase();
  const { rows } = await pool.query(
    "SELECT id, player_code, display_name, operator_id, pin_hash, active, failed_pin_attempts, locked_until FROM players WHERE player_code = $1",
    [code],
  );
  const p = rows[0];
  if (!p || !p.active || p.operator_id !== machine.operatorId) {
    await dummyVerify(input.pin);
    throw Errors.invalidCredentials();
  }
  if (p.locked_until && (p.locked_until as Date).getTime() > Date.now()) {
    throw Errors.locked("PLAYER_LOCKED", p.locked_until as Date);
  }

  if (!(await verifySecret(input.pin, p.pin_hash))) {
    const { rows: upd } = await pool.query(
      `UPDATE players
          SET failed_pin_attempts = CASE WHEN failed_pin_attempts + 1 >= $2 THEN 0 ELSE failed_pin_attempts + 1 END,
              locked_until = CASE WHEN failed_pin_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
        WHERE id = $1 RETURNING locked_until`,
      [p.id, MAX_FAILED_PIN_ATTEMPTS, PIN_LOCK_MINUTES],
    );
    const lockedUntil = upd[0]?.locked_until as Date | null;
    if (lockedUntil && lockedUntil.getTime() > Date.now()) throw Errors.locked("PLAYER_LOCKED", lockedUntil);
    throw Errors.invalidCredentials();
  }

  const token = randomToken("ps");
  const { elsewhere, replaced, balance } = await withTransaction(pool, async (tx) => {
    await tx.query("UPDATE players SET failed_pin_attempts = 0, locked_until = NULL WHERE id = $1", [p.id]);
    const elsewhere = await endSessions(tx, "player_id = $1 AND machine_id <> $2", [p.id, machine.machineId], "LOGGED_IN_ELSEWHERE");
    const replaced = await endSessions(tx, "machine_id = $1", [machine.machineId], "REPLACED");
    await tx.query("INSERT INTO player_sessions (player_id, machine_id, token_hash) VALUES ($1, $2, $3)", [
      p.id,
      machine.machineId,
      sha256(token),
    ]);
    await ensureWallet(tx, p.id);
    const { rows: w } = await tx.query("SELECT balance FROM wallet_accounts WHERE player_id = $1", [p.id]);
    return { elsewhere, replaced, balance: w[0].balance as number };
  });
  for (const m of elsewhere) hub.playerSessionEnded(m, "LOGGED_IN_ELSEWHERE");
  // Same-terminal replacement: the caller's own terminal already knows; nothing to push.
  void replaced;

  return {
    sessionToken: token,
    player: { playerId: p.id, playerCode: p.player_code, displayName: p.display_name },
    balance,
  };
}

/**
 * Validates a player session for this terminal. Ends it if idle past the timeout.
 * Touches last_seen_at on success.
 */
export async function resolvePlayerSession(
  pool: Pool,
  machineId: string,
  token: string,
  idleMinutes: number,
): Promise<PlayerSession> {
  const { rows } = await pool.query(
    `SELECT s.id, s.machine_id, s.last_seen_at, p.id AS player_id, p.player_code, p.display_name, p.active
       FROM player_sessions s JOIN players p ON p.id = s.player_id
      WHERE s.token_hash = $1 AND s.ended_at IS NULL`,
    [sha256(token)],
  );
  const s = rows[0];
  if (!s || s.machine_id !== machineId || !s.active) throw new ApiError(401, "SESSION_EXPIRED");
  if ((s.last_seen_at as Date).getTime() < Date.now() - idleMinutes * 60_000) {
    await pool.query("UPDATE player_sessions SET ended_at = now(), end_reason = 'IDLE_TIMEOUT' WHERE id = $1 AND ended_at IS NULL", [s.id]);
    throw new ApiError(401, "SESSION_EXPIRED");
  }
  await pool.query("UPDATE player_sessions SET last_seen_at = now() WHERE id = $1", [s.id]);
  return {
    sessionId: s.id,
    machineId,
    player: { playerId: s.player_id, playerCode: s.player_code, displayName: s.display_name },
  };
}

export async function logoutPlayer(pool: Pool, sessionId: string): Promise<void> {
  await pool.query("UPDATE player_sessions SET ended_at = now(), end_reason = 'LOGOUT' WHERE id = $1 AND ended_at IS NULL", [sessionId]);
}

/** Ends idle sessions; returns affected machines so their terminals can be told. */
export async function expireIdleSessions(pool: Pool, idleMinutes: number): Promise<string[]> {
  const { rows } = await pool.query(
    `UPDATE player_sessions SET ended_at = now(), end_reason = 'IDLE_TIMEOUT'
      WHERE ended_at IS NULL AND last_seen_at < now() - make_interval(mins => $1) RETURNING machine_id`,
    [idleMinutes],
  );
  return rows.map((r) => r.machine_id as string);
}

export async function getWallet(pool: Pool, playerId: string, limit = 20) {
  const { rows: w } = await pool.query("SELECT balance FROM wallet_accounts WHERE player_id = $1", [playerId]);
  const { rows } = await pool.query(
    `SELECT id, type, amount, balance_after, created_at FROM wallet_transactions
      WHERE player_id = $1 ORDER BY id DESC LIMIT $2`,
    [playerId, limit],
  );
  return {
    balance: (w[0]?.balance as number | undefined) ?? 0,
    transactions: rows.map((r) => ({
      id: r.id as number,
      type: r.type as string,
      amount: r.amount as number,
      balanceAfter: r.balance_after as number,
      createdAt: (r.created_at as Date).toISOString(),
    })),
  };
}
