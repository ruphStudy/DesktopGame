import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { registerDashboardRoutes } from "./api/dashboardRoutes.js";
import { registerHealthRoutes } from "./api/health.js";
import { registerReportRoutes } from "./api/reportRoutes.js";
import { registerAdminRoutes } from "./api/adminRoutes.js";
import { registerDashboardStatic } from "./api/dashboardStatic.js";
import { registerTerminalRoutes } from "./api/terminalRoutes.js";
import { TerminalTokens } from "./auth/terminalTokens.js";
import type { Pool } from "./db/pool.js";
import type { Env } from "./env.js";
import { registerErrorHandler } from "./http/errors.js";
import { attachSocketServer, type RealtimeServer } from "./realtime/socket.js";
import type { RoundResolution } from "./rounds/resolution.js";
import { createSettlementResolution } from "./rounds/settlement.js";
import { RoundScheduler } from "./rounds/scheduler.js";

export interface AppContext {
  app: FastifyInstance;
  realtime: RealtimeServer;
  scheduler: RoundScheduler;
}

export async function buildApp(env: Env, pool: Pool, resolution?: RoundResolution): Promise<AppContext> {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      redact: ["req.headers.authorization", "req.headers.cookie", 'req.headers["x-player-session"]'],
    },
    bodyLimit: 64 * 1024,
    trustProxy: false,
  });

  await app.register(cookie);
  registerErrorHandler(app);

  const tokens = new TerminalTokens(env.TERMINAL_JWT_SECRET!);
  const realtime = await attachSocketServer(app.server, {
    pool,
    tokens,
    playerIdleMinutes: env.PLAYER_IDLE_MINUTES,
    log: app.log,
  });

  registerHealthRoutes(app, pool, new Date());
  registerTerminalRoutes(app, { pool, tokens, hub: realtime.hub, playerIdleMinutes: env.PLAYER_IDLE_MINUTES });
  registerDashboardRoutes(app, { pool, hub: realtime.hub, cookieSecure: env.COOKIE_SECURE ?? env.APP_ENV === "production" });
  registerReportRoutes(app, pool, env.ACCOUNTING_TZ);
  await registerDashboardStatic(app);

  // Result + settlement (Sprint 6). Tests may inject another resolution (e.g. PENDING_RESOLUTION).
  const scheduler = new RoundScheduler(
    pool,
    resolution ?? createSettlementResolution({ accountingTz: env.ACCOUNTING_TZ }),
    realtime.roundListener,
    app.log,
  );

  registerAdminRoutes(app, { pool, scheduler, startedAt: new Date() });

  return { app, realtime, scheduler };
}
