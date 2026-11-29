// Sprint 10 simulator CLI. Runs ONLY against SIM_DATABASE_URL (see src/sim/guard.ts).
//   npm run sim:run -- --machines 20 --days 30 --scenario mixed --seed demo1 --reset
//   npm run sim:run -- --resume              continue an interrupted run
//   npm run sim:check                         consistency checks + audit replay
//   npm run sim:report [-- --out dir]         CSV/JSON reports for the run in the sim DB
//   npm run sim:status                        progress of the run in the sim DB
//   npm run sim:audit [-- --out dir]          machine_round_audit.csv from stored data (no re-run)
import { randomBytes } from "node:crypto";
import path from "node:path";
import { loadEnv } from "../env.js";
import { runConsistencyChecks } from "../sim/checks.js";
import { openSimulationDb } from "../sim/guard.js";
import { buildReport } from "../sim/report.js";
import { exportMachineRoundAudit } from "../sim/roundAudit.js";
import { loadRunConfig, runSimulation, type SimConfig } from "../sim/runner.js";
import { SCENARIOS, type Scenario } from "../sim/scenarios.js";
import { getActiveConfig } from "../config/service.js";

const [cmd, ...argv] = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const int = (n: string, def: number, min: number, max: number) => {
  const v = opt(n);
  if (v === undefined) return def;
  const x = Number(v);
  if (!Number.isInteger(x) || x < min || x > max) throw new Error(`--${n} must be an integer ${min}..${max}`);
  return x;
};

if (process.env.APP_ENV === "production") {
  console.error("Refusing: the simulator never runs with APP_ENV=production.");
  process.exit(1);
}
process.env.APP_ENV = "simulation";
const env = loadEnv();
const log = (m: string) => console.log(`[sim] ${m}`);

async function main(): Promise<void> {
  if (!["run", "check", "report", "status", "audit"].includes(cmd ?? "")) {
    console.log("Usage: npm run sim:run|sim:check|sim:report|sim:status -- [options]  (see docs/sprint-10-simulation.md)");
    process.exitCode = 1;
    return;
  }
  const pool = await openSimulationDb(env, { reset: cmd === "run" && flag("reset") });
  try {
    if (cmd === "run") {
      let cfg: SimConfig;
      const resume = flag("resume");
      if (resume) {
        const saved = await loadRunConfig(pool);
        if (!saved) throw new Error("no run to resume");
        cfg = { ...saved, maxRounds: opt("max-rounds") ? int("max-rounds", 0, 1, 1e6) : saved.maxRounds };
      } else {
        const scenario = (opt("scenario") ?? "mixed") as Scenario;
        if (!SCENARIOS.includes(scenario)) throw new Error(`--scenario must be one of ${SCENARIOS.join(", ")}`);
        const machines = int("machines", 20, 1, 100);
        if (![10, 20, 50, 100].includes(machines)) log(`note: ${machines} machines (presets are 10, 20, 50, 100)`);
        const active = await getActiveConfig(pool);
        const seed = opt("seed") ?? randomBytes(6).toString("hex");
        const days = int("days", 30, 1, 366);
        const startDate = opt("start-date") ?? "2026-01-01";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new Error("--start-date must be YYYY-MM-DD");
        cfg = {
          runId: `sim-${scenario}-${machines}m-${days}d-${seed}`.slice(0, 120),
          seed, scenario, machines, days,
          roundSeconds: int("round-seconds", active?.config.timing.roundSeconds ?? 900, 10, 86400),
          playersPerMachine: int("players", 3, 1, 20),
          startDate,
          startingBalance: int("balance", 20000, 100, 10_000_000),
          concurrency: int("concurrency", 8, 1, 32),
          maxRounds: opt("max-rounds") ? int("max-rounds", 0, 1, 1e6) : null,
          accountingTz: env.ACCOUNTING_TZ,
        };
      }
      log(`run ${cfg.runId}: ${cfg.machines} machines × ${cfg.playersPerMachine} players, ${cfg.days} days, round every ${cfg.roundSeconds}s, scenario ${cfg.scenario}, seed ${cfg.seed}`);
      const stats = await runSimulation(pool, cfg, { resume, log });
      log(`settled ${stats.roundsSettled} rounds, ${stats.bidsPlaced} bids in ${Math.round(stats.elapsedMs / 1000)}s`);
      const checks = flag("no-checks") ? null : await runConsistencyChecks(pool);
      if (checks) log(`checks: ${checks.filter((c) => c.violations === 0).length}/${checks.length} passed`);
      const out = opt("out") ?? path.join("sim-output", cfg.runId);
      const { summaryPath } = await buildReport(pool, cfg, out, { stats, checks });
      log(`report: ${summaryPath}`);
      const audit = await exportMachineRoundAudit(pool, cfg, out);
      log(`machine round audit: ${audit.file} (${audit.rows} rows)`);
      if (checks?.some((c) => c.violations)) process.exitCode = 2;
      return;
    }
    const cfg = await loadRunConfig(pool);
    if (!cfg) throw new Error("no simulation run in the simulation database");
    if (cmd === "status") {
      const { rows } = await pool.query("SELECT next_round, started_at, finished_at FROM sim_runs WHERE id = $1", [cfg.runId]);
      const total = Math.floor((cfg.days * 86400) / cfg.roundSeconds);
      log(`${cfg.runId}: round ${rows[0].next_round}/${total}${rows[0].finished_at ? " (finished)" : ""}`);
      return;
    }
    if (cmd === "audit") {
      const audit = await exportMachineRoundAudit(pool, cfg, opt("out") ?? path.join("sim-output", cfg.runId));
      log(`machine round audit: ${audit.file} (${audit.rows} rows)`);
      return;
    }
    const checks = await runConsistencyChecks(pool);
    for (const c of checks) console.log(`${c.violations ? "FAIL" : "PASS"} ${c.name}${c.violations ? ` (${c.violations})` : ""}`);
    if (cmd === "report") {
      const { summaryPath } = await buildReport(pool, cfg, opt("out") ?? path.join("sim-output", cfg.runId), { checks });
      log(`report: ${summaryPath}`);
      const audit = await exportMachineRoundAudit(pool, cfg, opt("out") ?? path.join("sim-output", cfg.runId));
      log(`machine round audit: ${audit.file} (${audit.rows} rows)`);
    }
    if (checks.some((c) => c.violations)) process.exitCode = 2;
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(`[sim] ${(err as Error).message}`);
  process.exitCode = 1;
});
