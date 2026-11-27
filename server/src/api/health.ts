import type { FastifyInstance } from "fastify";
import { getActiveConfig } from "../config/service.js";
import { pendingMigrations } from "../db/migrate.js";
import { pingDatabase, type Pool } from "../db/pool.js";

export function registerHealthRoutes(app: FastifyInstance, pool: Pool, startedAt: Date): void {
  // Liveness: process is up. No dependencies.
  app.get("/health", async () => ({
    status: "ok",
    uptimeSeconds: Math.round((Date.now() - startedAt.getTime()) / 1000),
    serverTime: Date.now(),
  }));

  // Readiness: database reachable, migrations applied, active config present.
  app.get("/health/ready", async (_req, reply) => {
    const database = await pingDatabase(pool);
    let pending: string[] = [];
    let config: { version: number; ruleVersion: number } | null = null;
    if (database) {
      try {
        pending = await pendingMigrations(pool);
        const active = pending.length === 0 ? await getActiveConfig(pool) : null;
        config = active ? { version: active.version, ruleVersion: active.ruleVersion } : null;
      } catch {
        /* reported as not ready below */
      }
    }
    const ready = database && pending.length === 0 && config !== null;
    return reply.code(ready ? 200 : 503).send({
      status: ready ? "ready" : "not_ready",
      checks: { database, pendingMigrations: pending, config },
    });
  });
}
