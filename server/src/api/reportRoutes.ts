import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { machineCumulatives, machinePeriods, networkSummary } from "../accounting/reports.js";
import { dashboardGuard, operatorScope } from "../auth/dashboardAuth.js";
import { getActiveConfig } from "../config/service.js";
import type { Pool } from "../db/pool.js";
import { analyzeOutcomes } from "../engine/analysis.js";
import { buildAnalysisInput } from "../engine/snapshot.js";
import { Errors } from "../http/errors.js";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Read-only reporting and analysis. Never changes accounting or rounds. */
export function registerReportRoutes(app: FastifyInstance, pool: Pool): void {
  const anyUser = { preHandler: dashboardGuard(pool) };
  const adminOnly = { preHandler: dashboardGuard(pool, ["ADMIN"]) };

  const activeConfig = async () => {
    const a = await getActiveConfig(pool);
    if (!a) throw Errors.notFound("active config");
    return a.config;
  };

  // Cumulative (never reset) per machine + warm-up + band; operators see their own machines.
  app.get("/api/v1/reports/machines", anyUser, async (req) => {
    const config = await activeConfig();
    const machines = await machineCumulatives(pool, config, { operatorId: operatorScope(req.dashboardUser!) });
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
