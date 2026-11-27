import type { BetDto, BetMutationRes, ErrorCode, RequestStatus } from "../../../shared/protocol/index.js";
import type { Pool, PoolClient } from "../db/pool.js";
import { withTransaction } from "../db/tx.js";
import { getConfigVersion } from "../rounds/repo.js";
import { ensureWallet, postWalletTransaction } from "../wallet/wallet.js";

// Bid placement / cancellation. Each accepted request is one transaction:
// bid row + wallet transaction + per-machine per-number totals + idempotency record.
// Lock order (deadlock-free): round FOR SHARE → wallet FOR UPDATE → bids FOR UPDATE → totals.
// The scheduler locks the round FOR UPDATE to lock it, so it waits for in-flight bids,
// and every later bid sees LOCKED.

export interface BidContext {
  machineId: string;
  playerId: string;
  sessionId: string;
}

export type BidResult = { ok: true; res: BetMutationRes; duplicate: boolean } | { ok: false; code: ErrorCode };

class Rejection extends Error {
  constructor(public readonly code: ErrorCode) {
    super(code);
  }
}

const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toBet(r: Record<string, unknown>): BetDto {
  return {
    betId: r.id as string,
    requestId: r.request_id as string,
    roundId: r.round_id as string,
    number: r.number as number,
    points: r.points as number,
    status: r.status as BetDto["status"],
    createdAt: (r.created_at as Date).getTime(),
  };
}

const BID_COLS = "id, request_id, round_id, number, points, status, created_at";

async function storedRequest(db: Pool | PoolClient, machineId: string, requestId: string): Promise<BidResult | null> {
  const { rows } = await db.query(
    "SELECT status, error_code, response FROM client_requests WHERE machine_id = $1 AND request_id = $2",
    [machineId, requestId],
  );
  if (!rows[0]) return null;
  return rows[0].status === "CONFIRMED"
    ? { ok: true, res: rows[0].response as BetMutationRes, duplicate: true }
    : { ok: false, code: rows[0].error_code as ErrorCode };
}

/** Locks the round for the request and enforces the expired-round rule (DB clock). */
async function lockOpenRound(tx: PoolClient, roundId: string) {
  if (!UUID.test(roundId)) throw new Rejection("ROUND_EXPIRED");
  const { rows } = await tx.query(
    "SELECT id, phase, locks_at, config_version, now() AS db_now FROM rounds WHERE id = $1 FOR SHARE",
    [roundId],
  );
  const r = rows[0];
  if (!r) {
    const { rowCount } = await tx.query("SELECT 1 FROM rounds WHERE phase = 'OPEN'");
    throw new Rejection(rowCount ? "ROUND_EXPIRED" : "ROUND_NOT_OPEN");
  }
  if (r.phase !== "OPEN" || (r.db_now as Date).getTime() >= (r.locks_at as Date).getTime()) throw new Rejection("ROUND_EXPIRED");
  return { id: r.id as string, configVersion: r.config_version as number };
}

async function lockWallet(tx: PoolClient, playerId: string): Promise<number> {
  await ensureWallet(tx, playerId);
  const { rows } = await tx.query("SELECT balance FROM wallet_accounts WHERE player_id = $1 FOR UPDATE", [playerId]);
  return rows[0].balance as number;
}

async function adjustTotals(tx: PoolClient, roundId: string, machineId: string, number: number, points: number, count: number) {
  if (points < 0) {
    // Decrement: the row exists (created by the bid). An INSERT candidate with negative values would fail its CHECK.
    await tx.query(
      `UPDATE round_bid_totals SET total_points = total_points + $4, bid_count = bid_count + $5, updated_at = now()
        WHERE round_id = $1 AND machine_id = $2 AND number = $3`,
      [roundId, machineId, number, points, count],
    );
    return;
  }
  await tx.query(
    `INSERT INTO round_bid_totals (round_id, machine_id, number, total_points, bid_count) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (round_id, machine_id, number) DO UPDATE SET
       total_points = round_bid_totals.total_points + EXCLUDED.total_points,
       bid_count = round_bid_totals.bid_count + EXCLUDED.bid_count,
       updated_at = now()`,
    [roundId, machineId, number, points, count],
  );
}

async function recordRequest(
  tx: Pool | PoolClient,
  ctx: BidContext,
  requestId: string,
  kind: "BET_PLACE" | "BET_CANCEL" | "BET_CLEAR",
  roundId: string | null,
  outcome: { res: BetMutationRes } | { code: ErrorCode },
): Promise<void> {
  const confirmed = "res" in outcome;
  await tx.query(
    `INSERT INTO client_requests (machine_id, request_id, kind, round_id, status, error_code, response)
     VALUES ($1, $2, $3, $4, $5, $6, $7) ${confirmed ? "" : "ON CONFLICT DO NOTHING"}`,
    [
      ctx.machineId,
      requestId,
      kind,
      roundId && UUID.test(roundId) ? roundId : null,
      confirmed ? "CONFIRMED" : "REJECTED",
      confirmed ? null : outcome.code,
      JSON.stringify(confirmed ? outcome.res : { code: outcome.code }),
    ],
  );
}

/** Runs one idempotent request: replays a stored outcome, else executes and records it. */
async function idempotent(
  pool: Pool,
  ctx: BidContext,
  requestId: string,
  kind: "BET_PLACE" | "BET_CANCEL" | "BET_CLEAR",
  roundId: string | null,
  work: (tx: PoolClient) => Promise<BetMutationRes>,
): Promise<BidResult> {
  if (!REQUEST_ID.test(requestId)) return { ok: false, code: "VALIDATION_FAILED" };
  const prior = await storedRequest(pool, ctx.machineId, requestId);
  if (prior) return prior;
  try {
    const res = await withTransaction(pool, async (tx) => {
      const out = await work(tx);
      await recordRequest(tx, ctx, requestId, kind, roundId, { res: out });
      return out;
    });
    return { ok: true, res, duplicate: false };
  } catch (err) {
    if (err instanceof Rejection) {
      await recordRequest(pool, ctx, requestId, kind, roundId, { code: err.code }).catch(() => undefined);
      return (await storedRequest(pool, ctx.machineId, requestId)) ?? { ok: false, code: err.code };
    }
    if ((err as { code?: string }).code === "23505") {
      // Same requestId raced in concurrently; the winner's outcome is authoritative.
      const winner = await storedRequest(pool, ctx.machineId, requestId);
      if (winner) return winner;
    }
    throw err;
  }
}

export async function placeBid(
  pool: Pool,
  ctx: BidContext,
  req: { requestId: string; roundId: string; number: unknown; points: unknown },
): Promise<BidResult> {
  return idempotent(pool, ctx, req.requestId, "BET_PLACE", req.roundId, async (tx) => {
    const round = await lockOpenRound(tx, req.roundId);
    const cfg = await getConfigVersion(tx, round.configVersion);
    const number = req.number;
    const points = req.points;
    if (typeof number !== "number" || !Number.isInteger(number) || number < cfg.numbers.min || number > cfg.numbers.max) {
      throw new Rejection("INVALID_NUMBER");
    }
    if (typeof points !== "number" || !Number.isSafeInteger(points) || points < cfg.limits.minBet) throw new Rejection("INVALID_POINTS");

    const balance = await lockWallet(tx, ctx.playerId);
    const { rows: sums } = await tx.query(
      `SELECT COALESCE(SUM(points), 0)::bigint AS round_total,
              COALESCE(SUM(points) FILTER (WHERE number = $3), 0)::bigint AS number_total
         FROM bids WHERE round_id = $1 AND player_id = $2 AND status = 'ACTIVE'`,
      [round.id, ctx.playerId, number],
    );
    if (sums[0].number_total + points > cfg.limits.maxBetPerNumber || sums[0].round_total + points > cfg.limits.maxBetPerRound) {
      throw new Rejection("LIMIT_EXCEEDED");
    }
    if (balance < points) throw new Rejection("INSUFFICIENT_BALANCE");

    const { rows } = await tx.query(
      `INSERT INTO bids (round_id, player_id, machine_id, session_id, request_id, number, points)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${BID_COLS}`,
      [round.id, ctx.playerId, ctx.machineId, ctx.sessionId, req.requestId, number, points],
    );
    const bet = toBet(rows[0]);
    const wallet = await postWalletTransaction(tx, {
      playerId: ctx.playerId,
      type: "BET_DEBIT",
      amount: -points,
      roundId: round.id,
      bidId: bet.betId,
      idempotencyKey: `bid:${bet.betId}:debit`,
    });
    await adjustTotals(tx, round.id, ctx.machineId, number, points, 1);
    return { bet, balance: wallet.balance };
  });
}

/** Cancels bids (already locked FOR UPDATE, ACTIVE) and refunds each exactly once. */
async function cancelLocked(tx: PoolClient, ctx: BidContext, roundId: string, bids: Record<string, unknown>[]): Promise<{ cancelled: BetDto[]; balance: number }> {
  let balance = await lockWallet(tx, ctx.playerId);
  const cancelled: BetDto[] = [];
  for (const b of bids) {
    const { rows } = await tx.query(
      `UPDATE bids SET status = 'CANCELLED', cancelled_at = now() WHERE id = $1 AND status = 'ACTIVE' RETURNING ${BID_COLS}`,
      [b.id],
    );
    if (!rows[0]) continue;
    const bet = toBet(rows[0]);
    const refund = await postWalletTransaction(tx, {
      playerId: ctx.playerId,
      type: "REVERSAL",
      amount: bet.points,
      roundId,
      bidId: bet.betId,
      idempotencyKey: `bid:${bet.betId}:refund`,
    });
    balance = refund.balance;
    await adjustTotals(tx, roundId, ctx.machineId, bet.number, -bet.points, -1);
    cancelled.push(bet);
  }
  return { cancelled, balance };
}

export async function cancelBid(pool: Pool, ctx: BidContext, req: { requestId: string; betId: string }): Promise<BidResult> {
  return idempotent(pool, ctx, req.requestId, "BET_CANCEL", null, async (tx) => {
    if (!UUID.test(req.betId)) throw new Rejection("BET_NOT_FOUND");
    const { rows: found } = await tx.query("SELECT round_id FROM bids WHERE id = $1 AND machine_id = $2 AND player_id = $3", [
      req.betId,
      ctx.machineId,
      ctx.playerId,
    ]);
    if (!found[0]) throw new Rejection("BET_NOT_FOUND");
    const round = await lockOpenRound(tx, found[0].round_id);
    await lockWallet(tx, ctx.playerId);
    const { rows } = await tx.query(`SELECT id FROM bids WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE`, [req.betId]);
    if (!rows[0]) throw new Rejection("BET_NOT_FOUND");
    const { cancelled, balance } = await cancelLocked(tx, ctx, round.id, rows);
    return { bet: cancelled[0], balance };
  });
}

export async function clearBids(pool: Pool, ctx: BidContext, req: { requestId: string; roundId: string }): Promise<BidResult> {
  return idempotent(pool, ctx, req.requestId, "BET_CLEAR", req.roundId, async (tx) => {
    const round = await lockOpenRound(tx, req.roundId);
    await lockWallet(tx, ctx.playerId);
    const { rows } = await tx.query(
      `SELECT id FROM bids WHERE round_id = $1 AND machine_id = $2 AND player_id = $3 AND status = 'ACTIVE' ORDER BY created_at FOR UPDATE`,
      [round.id, ctx.machineId, ctx.playerId],
    );
    const { cancelled, balance } = await cancelLocked(tx, ctx, round.id, rows);
    return { cancelled, balance };
  });
}

/** Reconnect recovery (§7.6): outcome of each requestId this machine sent. */
export async function requestStatuses(pool: Pool, machineId: string, requestIds: string[]): Promise<RequestStatus[]> {
  const ids = requestIds.filter((id) => typeof id === "string" && REQUEST_ID.test(id)).slice(0, 100);
  const { rows } = await pool.query(
    "SELECT request_id, status, error_code, response FROM client_requests WHERE machine_id = $1 AND request_id = ANY($2::text[])",
    [machineId, ids],
  );
  const byId = new Map(rows.map((r) => [r.request_id as string, r]));
  return ids.map((requestId): RequestStatus => {
    const r = byId.get(requestId);
    if (!r) return { requestId, state: "UNKNOWN" };
    if (r.status === "REJECTED") return { requestId, state: "REJECTED", code: r.error_code as ErrorCode };
    const res = r.response as BetMutationRes;
    return { requestId, state: "CONFIRMED", ...res };
  });
}

/** This terminal's bids for the player in a round (never other machines'). */
export async function machinePlayerBids(pool: Pool, roundId: string, machineId: string, playerId: string): Promise<BetDto[]> {
  const { rows } = await pool.query(
    `SELECT ${BID_COLS} FROM bids WHERE round_id = $1 AND machine_id = $2 AND player_id = $3 ORDER BY created_at`,
    [roundId, machineId, playerId],
  );
  return rows.map(toBet);
}
