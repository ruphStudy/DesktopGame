import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { registerDashboardRoutes } from "./api/dashboardRoutes.js";
import { registerHealthRoutes } from "./api/health.js";
import { registerReportRoutes } from "./api/reportRoutes.js";
import { registerTerminalRoutes } from "./api/terminalRoutes.js";
import { TerminalTokens } from "./auth/terminalTokens.js";
import type { Pool } from "./db/pool.js";
import type { Env } from "./env.js";
import { registerErrorHandler } from "./http/errors.js";
import { attachSocketServer, type RealtimeServer } from "./realtime/socket.js";
import { PENDING_RESOLUTION, type RoundResolution } from "./rounds/resolution.js";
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
  registerReportRoutes(app, pool);

  // Result resolution arrives in Sprint 6; until then rounds wait in RESOLVING (nothing fabricated).
  const scheduler = new RoundScheduler(pool, resolution ?? PENDING_RESOLUTION, realtime.roundListener, app.log);

  return { app, realtime, scheduler };
}
