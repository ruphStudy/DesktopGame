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
import { licenseEnforced, type Env } from "./env.js";
import { LicenseSigner } from "./licensing/signing.js";
import { registerLicenseRoutes } from "./api/licenseRoutes.js";
import { registerErrorHandler } from "./http/errors.js";
import { registerSecurity } from "./http/security.js";
import { attachSocketServer, type RealtimeServer } from "./realtime/socket.js";
import type { RoundResolution } from "./rounds/resolution.js";
import { createSettlementResolution } from "./rounds/settlement.js";
import { RoundScheduler } from "./rounds/scheduler.js";

/** TRUST_PROXY: "true" | comma-separated proxy addresses/CIDRs (e.g. 127.0.0.1). Unset = trust nothing. */
function parseTrustProxy(v: string | undefined): boolean | string[] {
  if (!v || v === "false") return false;
  if (v === "true") return true;
  return v.split(",").map((x) => x.trim()).filter(Boolean);
}

export interface AppContext {
  app: FastifyInstance;
  realtime: RealtimeServer;
  scheduler: RoundScheduler;
}

export async function buildApp(env: Env, pool: Pool, resolution?: RoundResolution): Promise<AppContext> {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      redact: ["req.headers.authorization", "req.headers.cookie", 'req.headers["x-player-session"]', 'res.headers["set-cookie"]'],
    },
    bodyLimit: 64 * 1024,
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    requestIdHeader: false,
    disableRequestLogging: env.APP_ENV === "production", // errors/warnings still logged; no per-request noise
  });

  await app.register(cookie);
  registerSecurity(app, { production: env.APP_ENV === "production", hsts: env.APP_ENV === "production" });
  registerErrorHandler(app);

  const signer = LicenseSigner.load({
    privateKeyPath: env.LICENSE_PRIVATE_KEY_PATH,
    publicKeyPath: env.LICENSE_PUBLIC_KEY_PATH,
    formatVersion: env.LICENSE_FORMAT_VERSION as 1 | 2,
    defaultGraceDays: env.LICENSE_GRACE_DAYS,
  });
  const tokens = new TerminalTokens(env.TERMINAL_JWT_SECRET!, licenseEnforced(env));
  const realtime = await attachSocketServer(app.server, {
    pool,
    tokens,
    playerIdleMinutes: env.PLAYER_IDLE_MINUTES,
    log: app.log,
    enforceLicense: licenseEnforced(env),
  });

  registerHealthRoutes(app, pool, new Date());
  registerTerminalRoutes(app, { pool, tokens, hub: realtime.hub, playerIdleMinutes: env.PLAYER_IDLE_MINUTES, accountingTz: env.ACCOUNTING_TZ });
  registerDashboardRoutes(app, { pool, hub: realtime.hub, cookieSecure: env.COOKIE_SECURE ?? env.APP_ENV === "production" });
  registerReportRoutes(app, pool, env.ACCOUNTING_TZ);
  registerLicenseRoutes(app, { pool, hub: realtime.hub, signer, tokens, enforced: licenseEnforced(env) });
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
