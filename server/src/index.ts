import { buildApp } from "./app.js";
import { ensureDefaultConfig } from "./config/service.js";
import { pendingMigrations } from "./db/migrate.js";
import { createPool } from "./db/pool.js";
import { resolveDatabaseUrl } from "./db/safety.js";
import { loadEnv } from "./env.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main(): Promise<void> {
  const env = loadEnv();
  if (env.APP_ENV === "simulation") {
    throw new Error("The HTTP server does not run with APP_ENV=simulation. Use the simulation CLI.");
  }

  const pool = createPool(resolveDatabaseUrl(env), env.DB_POOL_MAX);
  const pending = await pendingMigrations(pool);
  if (pending.length > 0) {
    await pool.end();
    throw new Error(`Pending migrations (${pending.join(", ")}). Run \`npm run migrate\` first.`);
  }
  await ensureDefaultConfig(pool);
  const { app, realtime, scheduler } = await buildApp(env, pool);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, "shutting down");
    const timer = setTimeout(() => {
      app.log.error("shutdown timed out; forcing exit");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();
    try {
      await scheduler.stop(); // finish the current tick, release leadership
      await realtime.close(); // disconnect sockets, stop timers, mark machines offline
      await app.close(); // stop accepting HTTP, finish in-flight requests
      await pool.end();
      process.exit(0);
    } catch (err) {
      app.log.error(err, "error during shutdown");
      process.exit(1);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  // Sprint 11: never keep running in an unknown state; the process manager restarts us and the
  // scheduler resumes from persisted round state (a RESOLVING round re-settles with the same seed).
  process.on("unhandledRejection", (reason) => {
    app.log.error({ err: reason instanceof Error ? reason.message : String(reason) }, "unhandled rejection");
    void shutdown("unhandledRejection");
  });
  process.on("uncaughtException", (err) => {
    app.log.fatal({ err: err.message }, "uncaught exception");
    void shutdown("uncaughtException");
  });

  await app.listen({ host: env.HOST, port: env.PORT });
  app.log.info(
    { env: env.APP_ENV, node: process.version, licenseEnforcement: env.LICENSE_ENFORCEMENT ?? "required", signing: !!env.LICENSE_PRIVATE_KEY_PATH, trustProxy: env.TRUST_PROXY ?? "false" },
    "game zone backend started",
  );
  await scheduler.start();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
