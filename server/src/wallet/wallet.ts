import type { PoolClient } from "../db/pool.js";

// Player wallets. Keyed by player only: never touches machine accounting
// (architecture §6.4). Bet/settlement flows (Sprint 3+) call these inside
// their own transaction.

export type WalletTxType = "GRANT" | "BET_DEBIT" | "WIN_CREDIT" | "ADJUST" | "REVERSAL";

export interface WalletTxInput {
  playerId: string;
  type: WalletTxType;
  amount: number; // signed: BET_DEBIT < 0; GRANT/WIN_CREDIT/REVERSAL > 0; ADJUST ≠ 0
  roundId?: string | null;
  bidId?: string | null;
  actorUserId?: string | null;
  idempotencyKey?: string | null;
  note?: string | null;
}

export class InsufficientBalanceError extends Error {
  constructor() {
    super("INSUFFICIENT_BALANCE");
  }
}

export async function ensureWallet(tx: PoolClient, playerId: string): Promise<void> {
  await tx.query("INSERT INTO wallet_accounts (player_id) VALUES ($1) ON CONFLICT (player_id) DO NOTHING", [playerId]);
}

/**
 * Posts one wallet transaction and updates the cached balance atomically.
 * Re-posting the same idempotencyKey returns the original result.
 * Must run inside a transaction.
 */
export async function postWalletTransaction(
  tx: PoolClient,
  input: WalletTxInput,
): Promise<{ transactionId: number; balance: number; duplicate: boolean }> {
  if (!Number.isInteger(input.amount) || input.amount === 0) throw new Error("amount must be a non-zero integer");

  if (input.idempotencyKey) {
    const { rows } = await tx.query(
      "SELECT id, balance_after FROM wallet_transactions WHERE idempotency_key = $1",
      [input.idempotencyKey],
    );
    if (rows[0]) return { transactionId: rows[0].id, balance: rows[0].balance_after, duplicate: true };
  }

  await ensureWallet(tx, input.playerId);
  const { rows } = await tx.query("SELECT balance FROM wallet_accounts WHERE player_id = $1 FOR UPDATE", [input.playerId]);
  const balance = rows[0].balance + input.amount;
  if (balance < 0) throw new InsufficientBalanceError();

  const ins = await tx.query(
    `INSERT INTO wallet_transactions
       (player_id, type, amount, balance_after, round_id, bid_id, actor_user_id, idempotency_key, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      input.playerId,
      input.type,
      input.amount,
      balance,
      input.roundId ?? null,
      input.bidId ?? null,
      input.actorUserId ?? null,
      input.idempotencyKey ?? null,
      input.note ?? null,
    ],
  );
  await tx.query("UPDATE wallet_accounts SET balance = $2, updated_at = now() WHERE player_id = $1", [input.playerId, balance]);
  return { transactionId: ins.rows[0].id, balance, duplicate: false };
}
