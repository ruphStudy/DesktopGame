import type { RoundPhase, RoundSnapshot } from "../../../shared/protocol/index.js";
import type { PayoutConfig } from "../config/defaults.js";
import { parsePayoutConfig } from "../config/schema.js";
import type { Pool, PoolClient } from "../db/pool.js";

export interface RoundRow {
  id: string;
  roundNumber: number;
  phase: RoundPhase;
  configVersion: number;
  ruleVersion: number;
  opensAt: Date;
  locksAt: Date;
  resolvesAt: Date;
  resolvedAt: Date | null;
  spinStartAt: Date | null;
  spinEndsAt: Date | null;
  settledAt: Date | null;
  winningNumber: number | null;
  seedCommitment: string | null;
}

export const ROUND_COLUMNS = `id, round_number, phase, config_version, rule_version, opens_at, locks_at, resolves_at,
  resolved_at, spin_start_at, spin_ends_at, settled_at, winning_number, seed_commitment`;

export function toRoundRow(r: Record<string, unknown>): RoundRow {
  return {
    id: r.id as string,
    roundNumber: Number(r.round_number),
    phase: r.phase as RoundPhase,
    configVersion: r.config_version as number,
    ruleVersion: r.rule_version as number,
    opensAt: r.opens_at as Date,
    locksAt: r.locks_at as Date,
    resolvesAt: r.resolves_at as Date,
    resolvedAt: (r.resolved_at as Date) ?? null,
    spinStartAt: (r.spin_start_at as Date) ?? null,
    spinEndsAt: (r.spin_ends_at as Date) ?? null,
    settledAt: (r.settled_at as Date) ?? null,
    winningNumber: (r.winning_number as number) ?? null,
    seedCommitment: (r.seed_commitment as string) ?? null,
  };
}

const ms = (d: Date | null) => (d ? d.getTime() : null);

/** Public snapshot: shared by all terminals; never contains bid data. Result hidden until SPINNING. */
export function toSnapshot(r: RoundRow): RoundSnapshot {
  const revealed = r.phase === "SPINNING" || r.phase === "SETTLED";
  return {
    roundId: r.id,
    roundNumber: r.roundNumber,
    phase: r.phase,
    opensAt: r.opensAt.getTime(),
    locksAt: r.locksAt.getTime(),
    resolvesAt: r.resolvesAt.getTime(),
    spinStartAt: revealed ? ms(r.spinStartAt) : null,
    spinEndsAt: revealed ? ms(r.spinEndsAt) : null,
    settledAt: ms(r.settledAt),
    winningNumber: revealed ? r.winningNumber : null,
    seedCommitment: r.seedCommitment,
    configVersion: r.configVersion,
    ruleVersion: r.ruleVersion,
  };
}

/** The single live (unsettled) round, if any. */
export async function getLiveRound(db: Pool | PoolClient, forUpdate = false): Promise<RoundRow | null> {
  const { rows } = await db.query(
    `SELECT ${ROUND_COLUMNS} FROM rounds WHERE phase <> 'SETTLED' ${forUpdate ? "FOR UPDATE" : ""}`,
  );
  return rows[0] ? toRoundRow(rows[0]) : null;
}

/** Live round, else the most recently settled one (for snapshots between rounds). */
export async function getCurrentRound(db: Pool | PoolClient): Promise<RoundRow | null> {
  const live = await getLiveRound(db);
  if (live) return live;
  const { rows } = await db.query(
    `SELECT ${ROUND_COLUMNS} FROM rounds WHERE phase = 'SETTLED' ORDER BY settled_at DESC LIMIT 1`,
  );
  return rows[0] ? toRoundRow(rows[0]) : null;
}

export async function getRecentWinningNumbers(db: Pool | PoolClient, limit = 10): Promise<number[]> {
  const { rows } = await db.query(
    "SELECT winning_number FROM rounds WHERE phase = 'SETTLED' ORDER BY settled_at DESC LIMIT $1",
    [limit],
  );
  return rows.map((r) => r.winning_number as number);
}

const configCache = new Map<number, PayoutConfig>();

/** Config versions are immutable, so they are cached. */
export async function getConfigVersion(db: Pool | PoolClient, version: number): Promise<PayoutConfig> {
  const cached = configCache.get(version);
  if (cached) return cached;
  const { rows } = await db.query("SELECT config FROM payout_config WHERE version = $1", [version]);
  if (!rows[0]) throw new Error(`payout_config v${version} missing`);
  const config = parsePayoutConfig(rows[0].config);
  configCache.set(version, config);
  return config;
}
