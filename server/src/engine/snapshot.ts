import type { Pool, PoolClient } from "../db/pool.js";
import { getConfigVersion } from "../rounds/repo.js";
import { ANALYSIS_SCHEMA_VERSION, type AnalysisConfig, type AnalysisInput, type MachineSnapshot } from "./analysis.js";

/**
 * Builds the reproducible analysis input for a round from the database:
 * per-machine per-number ACTIVE bid totals (round_bid_totals) and cumulative
 * machine accounts. Machine-keyed only: no player identity, no wallet data.
 * Includes every machine with history or bids this round (idle machines carry
 * zero bets and only affect network figures).
 * The returned object is what Sprint 6 stores in round_results.inputs for replay.
 */
export async function buildAnalysisInput(db: Pool | PoolClient, roundId: string): Promise<AnalysisInput> {
  const { rows: rr } = await db.query("SELECT id, config_version FROM rounds WHERE id = $1", [roundId]);
  if (!rr[0]) throw new Error(`round ${roundId} not found`);
  const cfg = await getConfigVersion(db, rr[0].config_version);
  const config: AnalysisConfig = {
    multiplier: cfg.multiplier,
    numbers: cfg.numbers,
    targetPayoutPct: cfg.targetPayoutPct,
    preferredBand: cfg.preferredBand,
    acceptableBand: cfg.acceptableBand,
    warmup: { rounds: cfg.warmup.rounds, minBetVolume: cfg.warmup.minBetVolume },
  };
  const size = cfg.numbers.max - cfg.numbers.min + 1;

  const { rows } = await db.query(
    `WITH ids AS (
       SELECT machine_id FROM machine_accounts
       UNION SELECT machine_id FROM round_bid_totals WHERE round_id = $1 AND total_points > 0
     )
     SELECT ids.machine_id,
            COALESCE(a.cum_bet, 0) AS cum_bet, COALESCE(a.cum_won, 0) AS cum_won,
            COALESCE(a.rounds_with_bets, 0) AS rounds_with_bets, a.warmup_completed_at IS NOT NULL AS warmup_completed,
            (SELECT COALESCE(json_object_agg(t.number, t.total_points), '{}'::json)
               FROM round_bid_totals t WHERE t.round_id = $1 AND t.machine_id = ids.machine_id) AS per_number,
            (SELECT COALESCE(MAX(b.points), 0) FROM bids b
              WHERE b.round_id = $1 AND b.machine_id = ids.machine_id AND b.status = 'ACTIVE') AS largest_bid
       FROM ids LEFT JOIN machine_accounts a ON a.machine_id = ids.machine_id
      ORDER BY ids.machine_id`,
    [roundId],
  );

  const machines: MachineSnapshot[] = rows.map((r) => {
    const per = r.per_number as Record<string, number>;
    const bets = Array.from({ length: size }, (_, i) => Number(per[String(i + cfg.numbers.min)] ?? 0));
    return {
      machineId: r.machine_id,
      cumBet: r.cum_bet,
      cumWon: r.cum_won,
      roundsWithBets: r.rounds_with_bets,
      warmupCompleted: r.warmup_completed,
      bets,
      largestBid: r.largest_bid,
    };
  });

  return { schemaVersion: ANALYSIS_SCHEMA_VERSION, roundId, configVersion: rr[0].config_version, config, machines };
}
