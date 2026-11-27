import pg from "pg";

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

// BIGINT (int8) columns hold points; parse to number. Values stay far below
// Number.MAX_SAFE_INTEGER for virtual points.
pg.types.setTypeParser(20, (v) => Number(v));
// DATE (accounting days) stays a 'YYYY-MM-DD' string: no local-timezone shift.
pg.types.setTypeParser(1082, (v) => v);

export function createPool(connectionString: string, max: number): Pool {
  const pool = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: "game-zone-server",
  });
  pool.on("error", (err) => {
    // Idle client errors (e.g. server restart) must not crash the process.
    console.error("[db] idle client error", err.message);
  });
  return pool;
}

export async function pingDatabase(pool: Pool): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
