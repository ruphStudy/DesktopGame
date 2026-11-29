import { createWriteStream } from "node:fs";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { isWarmupComplete, payoutPct } from "../accounting/metrics.js";
import { getConfigVersion } from "../rounds/repo.js";
import type { Pool } from "../db/pool.js";
import type { AnalysisInput } from "../engine/analysis.js";
import { detUuid } from "./rng.js";
import type { SimConfig } from "./runner.js";
import { planMachines } from "./scenarios.js";

// Machine-wise round audit history: one row per registered machine per settled round, read from
// data already stored by settlement (round_results.inputs snapshot, winning number, diagnostics).
// Read-only; nothing is recomputed by the engine. Machines registered but idle in a round
// (inactive/dormant/not yet bidding) get a row with zero bids.

const HEADER = [
  "round_index", "sim_at", "account_day", "round_id", "machine_id", "machine_code", "machine_name", "profile", "active_this_round",
  ...Array.from({ length: 10 }, (_, i) => `bid_n${i + 1}`),
  "winning_number", "total_bid", "awarded", "round_payout_pct",
  "opening_cum_bet", "opening_cum_won", "opening_cum_payout_pct", "closing_cum_bet", "closing_cum_won", "closing_cum_payout_pct",
  "rounds_with_bets_after", "warmup_complete_before", "warmup_complete_after", "machine_diagnostics", "round_diagnostics",
];

const esc = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const r2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);

export async function exportMachineRoundAudit(pool: Pool, cfg: SimConfig, outDir: string): Promise<{ file: string; rows: number }> {
  mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, "machine_round_audit.csv");
  const out = createWriteStream(file);
  const write = (cols: unknown[]) => (out.write(cols.map(esc).join(",") + "\n") ? Promise.resolve() : new Promise<void>((r) => out.once("drain", () => r())));
  await write(HEADER);

  const { machines: plan } = planMachines(cfg.seed, cfg.scenario, cfg.machines, cfg.days);
  const profileOf = new Map(plan.map((m) => [detUuid(cfg.seed, `machine:${m.index}`), m.profile]));
  const { rows: machines } = await pool.query("SELECT id, machine_code, name, created_at FROM machines ORDER BY machine_code");
  const cfgCache = new Map<number, Awaited<ReturnType<typeof getConfigVersion>>>();

  let rows = 0;
  let after = -1;
  for (;;) {
    const { rows: rounds } = await pool.query(
      `SELECT k.round_index, k.sim_at, to_char(k.account_day, 'YYYY-MM-DD') AS day, r.id, r.created_at, rr.winning_number,
              rr.config_version, rr.inputs, rr.analysis->'diagnostics' AS diagnostics
         FROM sim_round_clock k JOIN rounds r ON r.id = k.round_id JOIN round_results rr ON rr.round_id = r.id
        WHERE k.round_index > $1 ORDER BY k.round_index LIMIT 200`,
      [after],
    );
    if (!rounds.length) break;
    after = rounds[rounds.length - 1].round_index;
    for (const r of rounds) {
      if (!cfgCache.has(r.config_version)) cfgCache.set(r.config_version, await getConfigVersion(pool, r.config_version));
      const c = cfgCache.get(r.config_version)!;
      const input = r.inputs as AnalysisInput;
      const snap = new Map(input.machines.map((m) => [m.machineId, m]));
      const diags = (r.diagnostics ?? []) as { code: string; machineId?: string }[];
      const roundCodes = [...new Set(diags.filter((d) => !d.machineId).map((d) => d.code))].join(" ");
      for (const m of machines) {
        if ((m.created_at as Date) > (r.created_at as Date)) continue; // not registered yet at this round
        const s = snap.get(m.id);
        const bets = s?.bets ?? Array(c.numbers.max - c.numbers.min + 1).fill(0);
        const openBet = s?.cumBet ?? 0, openWon = s?.cumWon ?? 0, roundsBefore = s?.roundsWithBets ?? 0;
        const bet = bets.reduce((a, b) => a + b, 0);
        const won = bets[r.winning_number - c.numbers.min] * c.multiplier;
        const closeBet = openBet + bet, closeWon = openWon + won;
        const roundsAfter = roundsBefore + (bet > 0 ? 1 : 0);
        const warmBefore = s?.warmupCompleted ?? false;
        const warmAfter = warmBefore || isWarmupComplete({ roundsWithBets: roundsAfter, cumBet: closeBet, warmupCompletedAt: null }, c.warmup);
        const mCodes = [...new Set(diags.filter((d) => d.machineId === m.id).map((d) => d.code))].join(" ");
        await write([
          r.round_index, (r.sim_at as Date).toISOString(), r.day, r.id, m.id, m.machine_code, m.name, profileOf.get(m.id) ?? "", bet > 0,
          ...bets, r.winning_number, bet, won, r2(payoutPct(bet, won)),
          openBet, openWon, r2(payoutPct(openBet, openWon)), closeBet, closeWon, r2(payoutPct(closeBet, closeWon)),
          roundsAfter, warmBefore, warmAfter, mCodes, roundCodes,
        ]);
        rows++;
      }
    }
  }
  await new Promise<void>((res, rej) => out.end((err?: Error | null) => (err ? rej(err) : res())));
  return { file, rows };
}
