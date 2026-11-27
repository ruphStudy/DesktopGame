import type { Env } from "../env.js";

function dbIdentity(url: string): string {
  const u = new URL(url);
  const host = (u.hostname || "localhost").toLowerCase();
  const normalizedHost = host === "127.0.0.1" || host === "::1" ? "localhost" : host;
  return `${normalizedHost}:${u.port || "5432"}/${u.pathname.replace(/^\//, "").toLowerCase()}`;
}

function dbName(url: string): string {
  return new URL(url).pathname.replace(/^\//, "").toLowerCase();
}

/**
 * Simulation must never touch live data. Refuses unless:
 * - APP_ENV is not production,
 * - SIM_DATABASE_URL is set and points to a different database than DATABASE_URL,
 * - the simulation database name contains "sim".
 */
export function assertSimulationDatabaseSafe(env: Env): string {
  if (env.APP_ENV === "production") {
    throw new Error("Simulation is not allowed when APP_ENV=production.");
  }
  const simUrl = env.SIM_DATABASE_URL;
  if (!simUrl) throw new Error("SIM_DATABASE_URL is not set.");
  if (!dbName(simUrl).includes("sim")) {
    throw new Error(`Simulation database name must contain "sim" (got "${dbName(simUrl)}").`);
  }
  if (env.DATABASE_URL && dbIdentity(simUrl) === dbIdentity(env.DATABASE_URL)) {
    throw new Error("SIM_DATABASE_URL must not point to the live DATABASE_URL.");
  }
  return simUrl;
}

/** Database URL for the current APP_ENV (simulation is guarded). */
export function resolveDatabaseUrl(env: Env, opts: { simulation?: boolean } = {}): string {
  if (opts.simulation || env.APP_ENV === "simulation") return assertSimulationDatabaseSafe(env);
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");
  return env.DATABASE_URL;
}
