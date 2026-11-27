import type { Pool, PoolClient } from "./pool.js";

export type IsolationLevel = "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";

const RETRYABLE_CODES = new Set(["40001", "40P01"]); // serialization_failure, deadlock_detected

/**
 * Runs `fn` inside one transaction. Commits on success, rolls back on error.
 * Serialization failures and deadlocks are retried up to `retries` times.
 */
export async function withTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
  opts: { isolation?: IsolationLevel; retries?: number } = {},
): Promise<T> {
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${opts.isolation ?? "READ COMMITTED"}`);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const code = (err as { code?: string }).code;
      if (code && RETRYABLE_CODES.has(code) && attempt < retries) continue;
      throw err;
    } finally {
      client.release();
    }
  }
}
