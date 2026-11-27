import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ensureDefaultConfig } from "../config/service.js";
import { loadEnv } from "../env.js";
import { createPool, type Pool } from "./pool.js";
import { resolveDatabaseUrl } from "./safety.js";

// Walk up from this file (src/db or dist/server/src/db) to the server root.
function findMigrationsDir(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, "migrations");
    if (existsSync(candidate) && existsSync(path.join(dir, "package.json"))) return candidate;
    dir = path.dirname(dir);
  }
  throw new Error("migrations directory not found");
}
const MIGRATIONS_DIR = findMigrationsDir();
const MIGRATION_LOCK_KEY = 727_001; // advisory lock id for migrations

async function listMigrationFiles(): Promise<string[]> {
  const files = await readdir(MIGRATIONS_DIR);
  return files.filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort();
}

async function ensureTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
}

export async function pendingMigrations(pool: Pool): Promise<string[]> {
  await ensureTable(pool);
  const { rows } = await pool.query<{ name: string }>("SELECT name FROM schema_migrations");
  const applied = new Set(rows.map((r) => r.name));
  return (await listMigrationFiles()).filter((f) => !applied.has(f));
}

/** Applies pending migrations in order, each in its own transaction, under an advisory lock. */
export async function runMigrations(pool: Pool, log: (msg: string) => void = console.log): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await ensureTable(pool);
    for (const file of await pendingMigrations(pool)) {
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
        log(`[migrate] applied ${file}`);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
    if (applied.length === 0) log("[migrate] up to date");
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

// CLI: `npm run migrate` (live/dev DB) or `npm run migrate:sim` (guarded simulation DB).
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const simulation = process.argv.includes("--sim");
  let url: string;
  try {
    url = resolveDatabaseUrl(loadEnv(), { simulation });
  } catch (err) {
    console.error(`[migrate] refused: ${(err as Error).message}`);
    process.exit(1);
  }
  const pool = createPool(url, 2);
  runMigrations(pool)
    .then(() => ensureDefaultConfig(pool))
    .then(() => pool.end())
    .catch(async (err) => {
      console.error(err instanceof Error ? err.message : err);
      await pool.end().catch(() => undefined);
      process.exit(1);
    });
}
