import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { machineCumulatives, machinePeriods, networkSummary } from "../accounting/reports.js";
import { dashboardGuard, operatorScope } from "../auth/dashboardAuth.js";
import { getActiveConfig } from "../config/service.js";
import type { Pool } from "../db/pool.js";
import { analyzeOutcomes } from "../engine/analysis.js";
import { buildAnalysisInput } from "../engine/snapshot.js";
import { Errors } from "../http/errors.js";
import { accountDayOf } from "../accounting/accountDay.js";
import { totals } from "../accounting/metrics.js";
import { buildPeriodReport } from "../accounting/periodReport.js";
import { getCurrentRound, toSnapshot } from "../rounds/repo.js";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Read-only reporting and analysis. Never changes accounting or rounds. */
export function registerReportRoutes(app: FastifyInstance, pool: Pool, accountingTz: string): void {
  const anyUser = { preHandler: dashboardGuard(pool) };
  const adminOnly = { preHandler: dashboardGuard(pool, ["ADMIN"]) };

  const activeConfig = async () => {
    const a = await getActiveConfig(pool);
    if (!a) throw Errors.notFound("active config");
    return a.config;
  };

  // Cumulative (never reset) per machine + warm-up + band; operators see their own machines.
  app.get("/api/v1/reports/machines", anyUser, async (req) => {
    const { operatorId } = z.object({ operatorId: z.string().uuid().optional() }).parse(req.query);
    const config = await activeConfig();
    const machines = await machineCumulatives(pool, config, { operatorId: operatorScope(req.dashboardUser!) ?? operatorId ?? null });
    return { machines, network: networkSummary(machines, config) };
  });

  // Period view (day/week/month) with opening/closing cumulative (carry-forward).
  app.get("/api/v1/reports/machines/:id/periods", anyUser, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const q = z.object({ period: z.enum(["day", "week", "month"]).default("day"), from: Day, to: Day }).parse(req.query);
    const config = await activeConfig();
    const [machine] = await machineCumulatives(pool, config, { operatorId: operatorScope(req.dashboardUser!), machineId: id });
    if (!machine) throw Errors.notFound("machine");
    return { machine, periods: await machinePeriods(pool, id, q.period, q.from, q.to) };
  });

  // Operator/admin overview: machines, presence, active players, current round, today + cumulative.
  app.get("/api/v1/dashboard/overview", anyUser, async (req) => {
    const scope = operatorScope(req.dashboardUser!);
    const today = accountDayOf(new Date(), accountingTz);
    const { rows: m } = await pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE is_online)::int AS online,
              count(*) FILTER (WHERE status = 'ACTIVE')::int AS active,
              count(*) FILTER (WHERE status = 'PENDING')::int AS pending,
              count(*) FILTER (WHERE status = 'DISABLED')::int AS disabled
         FROM machines WHERE ($1::uuid IS NULL OR operator_id = $1)`,
      [scope],
    );
    const { rows: p } = await pool.query(
      `SELECT count(*)::int AS n FROM player_sessions s JOIN machines mm ON mm.id = s.machine_id
        WHERE s.ended_at IS NULL AND ($1::uuid IS NULL OR mm.operator_id = $1)`,
      [scope],
    );
    const { rows: t } = await pool.query(
      `SELECT COALESCE(SUM(d.day_bet), 0)::bigint AS bet, COALESCE(SUM(d.day_won), 0)::bigint AS won,
              COALESCE(SUM(d.rounds_with_bets), 0)::int AS rounds
         FROM machine_daily_totals d JOIN machines mm ON mm.id = d.machine_id
        WHERE d.account_day = $2 AND ($1::uuid IS NULL OR mm.operator_id = $1)`,
      [scope, today],
    );
    const { rows: c } = await pool.query(
      `SELECT COALESCE(SUM(a.cum_bet), 0)::bigint AS bet, COALESCE(SUM(a.cum_won), 0)::bigint AS won
         FROM machine_accounts a JOIN machines mm ON mm.id = a.machine_id WHERE ($1::uuid IS NULL OR mm.operator_id = $1)`,
      [scope],
    );
    const round = await getCurrentRound(pool);
    return {
      accountDay: today,
      accountingTimeZone: accountingTz,
      machines: { ...m[0], offline: m[0].total - m[0].online },
      activePlayers: p[0].n,
      round: round ? toSnapshot(round) : null,
      serverTime: Date.now(),
      today: { ...totals(t[0].bet, t[0].won), rounds: t[0].rounds },
      cumulative: totals(c[0].bet, c[0].won),
      unit: "virtual points",
    };
  });

  // Period / custom-range reports with opening, period and closing totals (carry-forward).
  app.get("/api/v1/reports/periods", anyUser, async (req) => {
    const q = z
      .object({ bucket: z.enum(["day", "week", "month"]).default("day"), from: Day, to: Day, machineId: z.string().uuid().optional(), operatorId: z.string().uuid().optional() })
      .parse(req.query);
    // Operators are pinned to their own scope; admins may narrow to one operator (or see the network).
    const scope = operatorScope(req.dashboardUser!) ?? q.operatorId ?? null;
    if (q.machineId) {
      const { rows } = await pool.query("SELECT operator_id FROM machines WHERE id = $1", [q.machineId]);
      if (!rows[0] || (scope && rows[0].operator_id !== scope)) throw Errors.notFound("machine");
    }
    return buildPeriodReport(pool, { operatorId: scope, machineId: q.machineId ?? null }, q.bucket, q.from, q.to);
  });

  // All-machine analysis (admin).
  app.get("/api/v1/reports/summary", adminOnly, async () => {
    const config = await activeConfig();
    return networkSummary(await machineCumulatives(pool, config), config);
  });

  // Outcome projection for a round (admin, read-only; selects nothing).
  app.get("/api/v1/analysis/rounds/:id", adminOnly, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const input = await buildAnalysisInput(pool, id).catch(() => {
      throw Errors.notFound("round");
    });
    return { input, analysis: analyzeOutcomes(input) };
  });
}
