import { accountDayOf } from "../accounting/accountDay.js";
import { recordMachineRound } from "../accounting/ledger.js";
import { writeAudit, SYSTEM_ACTOR } from "../audit.js";
import type { PayoutConfig } from "../config/defaults.js";
import type { PoolClient } from "../db/pool.js";
import { analyzeOutcomes } from "../engine/analysis.js";
import { deriveSpinDurationMs, generateSeed, getResultEngine, seedCommitment, type StrategyParams } from "../engine/result.js";
import { buildAnalysisInput } from "../engine/snapshot.js";
import { postWalletTransaction } from "../wallet/wallet.js";
import type { RoundRow } from "./repo.js";
import type { ResolvedOutcome, RoundResolution } from "./resolution.js";

export function strategyParams(cfg: PayoutConfig): StrategyParams {
  return {
    targetPayoutPct: cfg.targetPayoutPct,
    preferredBand: cfg.preferredBand,
    acceptableBand: cfg.acceptableBand,
    warmupWeight: cfg.warmup.weight,
  };
}

/**
 * Result + settlement (Sprint 6). Runs inside the scheduler's transaction with the
 * round row locked FOR UPDATE in RESOLVING, so bids are frozen. All-or-nothing:
 * result row, bid statuses, WIN_CREDIT transactions, machine ledger, daily totals
 * and warm-up progress commit together, or the whole thing rolls back and the
 * round stays RESOLVING to be retried (same seed → same result).
 */
export function createSettlementResolution(opts: { accountingTz: string; /** Simulation clock (Sprint 10); defaults to wall time. */ now?: () => Date }): RoundResolution {
  return {
    async resolve(tx: PoolClient, round: RoundRow, cfg: PayoutConfig): Promise<ResolvedOutcome | null> {
      // Already resolved (defensive; result and phase change normally commit together).
      const done = await tx.query("SELECT winning_number, spin_duration_ms FROM round_results WHERE round_id = $1", [round.id]);
      if (done.rows[0]) return { winningNumber: done.rows[0].winning_number, spinDurationMs: done.rows[0].spin_duration_ms };

      // Seed: created at open; legacy rounds opened before Sprint 6 get one now (no prior commitment).
      let seed: string;
      let commitment: string | null;
      const s = await tx.query("SELECT server_seed FROM round_seeds WHERE round_id = $1", [round.id]);
      if (s.rows[0]) {
        seed = s.rows[0].server_seed;
        const c = await tx.query("SELECT seed_commitment FROM rounds WHERE id = $1", [round.id]);
        commitment = c.rows[0].seed_commitment;
      } else {
        seed = generateSeed();
        commitment = null;
        await tx.query("INSERT INTO round_seeds (round_id, server_seed) VALUES ($1, $2)", [round.id, seed]);
      }

      // Machine-keyed input snapshot (no players, no wallets) and integrity check against bids.
      const input = await buildAnalysisInput(tx, round.id);
      const { rows: bidSums } = await tx.query(
        `SELECT machine_id, number, SUM(points)::bigint AS pts FROM bids
          WHERE round_id = $1 AND status = 'ACTIVE' GROUP BY machine_id, number`,
        [round.id],
      );
      const fromBids = new Map(bidSums.map((r) => [`${r.machine_id}:${r.number}`, r.pts as number]));
      for (const m of input.machines) {
        m.bets.forEach((pts, i) => {
          if ((fromBids.get(`${m.machineId}:${i + cfg.numbers.min}`) ?? 0) !== pts) {
            throw new Error(`bid totals mismatch for machine ${m.machineId} number ${i + cfg.numbers.min}`);
          }
        });
      }

      // Result: engine reads only the round id and seed (random engine ignores bids).
      const engine = getResultEngine(cfg.resultEngine);
      // Random mode reads only the seed; strategy mode also reads the machine-keyed input (disclosed rules).
      const selection = engine.select({ roundId: round.id, seed, numbers: cfg.numbers, input, strategy: strategyParams(cfg) });
      const winningNumber = selection.winningNumber;
      const spinDurationMs = deriveSpinDurationMs(seed, round.id, cfg.timing.spinDurationMs);

      // Settle bids: WON = number matches, credited exactly multiplier × points (stake not returned separately).
      const { rows: settled } = await tx.query(
        `UPDATE bids SET
           status = CASE WHEN number = $2 THEN 'WON' ELSE 'LOST' END,
           winning_points = CASE WHEN number = $2 THEN points * $3 ELSE 0 END
         WHERE round_id = $1 AND status = 'ACTIVE'
         RETURNING id, player_id, machine_id, points, status, winning_points`,
        [round.id, winningNumber, cfg.multiplier],
      );
      const perMachine = new Map<string, { bet: number; won: number }>();
      let totalPayout = 0;
      let winningBids = 0;
      for (const b of settled) {
        const m = perMachine.get(b.machine_id) ?? { bet: 0, won: 0 };
        m.bet += b.points;
        m.won += b.winning_points;
        perMachine.set(b.machine_id, m);
        if (b.status === "WON") {
          winningBids++;
          totalPayout += b.winning_points;
          await postWalletTransaction(tx, {
            playerId: b.player_id,
            type: "WIN_CREDIT",
            amount: b.winning_points,
            roundId: round.id,
            bidId: b.id,
            idempotencyKey: `bid:${b.id}:win`,
          });
        }
      }

      // Machine accounting (participating machines only; empty rounds write nothing).
      const accountDay = accountDayOf(opts.now ? opts.now() : new Date(), opts.accountingTz);
      for (const [machineId, t] of [...perMachine.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const expectedWon = input.machines.find((x) => x.machineId === machineId)!.bets[winningNumber - cfg.numbers.min] * cfg.multiplier;
        if (expectedWon !== t.won) throw new Error(`payout mismatch for machine ${machineId}`);
        await recordMachineRound(tx, { machineId, roundId: round.id, accountDay, bet: t.bet, won: t.won }, cfg.warmup);
      }

      // Audit record: analysis is reporting only (deviations, infeasibility), it did not choose the number.
      const analysis = analyzeOutcomes(input);
      const chosen = analysis.outcomes.find((o) => o.number === winningNumber)!;
      const totalBet = analysis.round.totalBet;
      await tx.query(
        `INSERT INTO round_results
           (round_id, winning_number, seed, per_number_bets, candidate_costs, inputs, config_version, rule_version,
            engine_id, engine_version, seed_commitment, spin_duration_ms, input_hash, total_bet, total_payout, winning_bids, analysis)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          round.id,
          winningNumber,
          seed,
          JSON.stringify(Object.fromEntries(analysis.round.perNumber.map((v, i) => [String(i + cfg.numbers.min), v]))),
          JSON.stringify(
            analysis.outcomes.map((o) => ({
              number: o.number,
              roundPayout: o.roundPayout,
              networkWeightedPayoutPct: o.network.weightedPayoutPct,
              allWithinTargetBand: o.allWithinTargetBand,
              cost: selection.proof.costs?.find((c) => c.number === o.number)?.cost ?? null,
            })),
          ),
          JSON.stringify(input),
          round.configVersion,
          round.ruleVersion,
          engine.id,
          engine.version,
          commitment,
          spinDurationMs,
          analysis.inputHash,
          totalBet,
          totalPayout,
          winningBids,
          JSON.stringify({
            engineUsesBids: engine.usesBids,
            proof: selection.proof,
            selectedOutcome: { number: chosen.number, network: chosen.network, machines: chosen.machines },
            feasibility: analysis.feasibility,
            noCommonOutcomeSatisfiesAll: !analysis.feasibility.commonOutcomeSatisfiesAll && analysis.round.participatingMachines > 0,
            diagnostics: analysis.diagnostics,
            targetsAreGuarantees: false,
          }),
        ],
      );
      if (commitment && seedCommitment(seed) !== commitment) throw new Error("seed does not match commitment");

      await writeAudit(tx, SYSTEM_ACTOR, "round.settle", "round", round.id, null, {
        winningNumber,
        engine: `${engine.id}@${engine.version}`,
        totalBet,
        totalPayout,
        winningBids,
        machines: perMachine.size,
      });
      return { winningNumber, spinDurationMs };
    },
  };
}
