import { app } from "electron";
import path from "path";

export interface RoundHistoryRecord {
  id: string;
  gameType: string;
  completedAt: number;
  winningSelection: number;
  totalEntries: number;
  totalPoints: number;
  winnerCount: number;
  totalWinningPoints: number;
}

interface PreparedStatementLike {
  run: (...params: unknown[]) => unknown;
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Record<string, unknown>[];
}

interface DatabaseSyncLike {
  exec: (sql: string) => void;
  prepare: (sql: string) => PreparedStatementLike;
  close: () => void;
}

type DatabaseSyncCtor = new (filename: string) => DatabaseSyncLike;

let db: DatabaseSyncLike | null = null;

function loadDatabaseSyncCtor(): DatabaseSyncCtor | null {
  try {
    // node:sqlite is a Node/Electron built-in — no extra dependency, no
    // native-module compilation or ABI-mismatch risk. Loaded lazily via
    // require() (not a static import) so an older/unsupported runtime
    // degrades gracefully instead of crashing the app at startup.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("node:sqlite") as { DatabaseSync: DatabaseSyncCtor };
    return mod.DatabaseSync;
  } catch (err) {
    console.error("[database] node:sqlite unavailable; local persistence disabled.", err);
    return null;
  }
}

/** Opens (or creates) the local database and ensures tables exist. Never
 * drops existing data. Safe to call once at app startup. */
export function initDatabase(): void {
  const DatabaseSync = loadDatabaseSyncCtor();
  if (!DatabaseSync) return;

  try {
    const dbPath = path.join(app.getPath("userData"), "game-zone.db");
    db = new DatabaseSync(dbPath);

    db.exec(`
      CREATE TABLE IF NOT EXISTS round_history (
        id TEXT PRIMARY KEY,
        game_type TEXT NOT NULL,
        completed_at INTEGER NOT NULL,
        winning_selection INTEGER NOT NULL,
        total_entries INTEGER NOT NULL,
        total_points INTEGER NOT NULL,
        winner_count INTEGER NOT NULL,
        total_winning_points INTEGER NOT NULL
      );
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  } catch (err) {
    console.error("[database] Failed to open/initialize database.", err);
    db = null;
  }
}

export function closeDatabase(): void {
  if (!db) return;
  try {
    db.close();
  } catch (err) {
    console.error("[database] Failed to close database.", err);
  } finally {
    db = null;
  }
}

export function saveRoundHistory(record: RoundHistoryRecord): boolean {
  if (!db) return false;
  try {
    db.prepare(
      `INSERT INTO round_history
        (id, game_type, completed_at, winning_selection, total_entries, total_points, winner_count, total_winning_points)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      record.id,
      record.gameType,
      record.completedAt,
      record.winningSelection,
      record.totalEntries,
      record.totalPoints,
      record.winnerCount,
      record.totalWinningPoints,
    );
    return true;
  } catch (err) {
    console.error("[database] Failed to save round history.", err);
    return false;
  }
}

export function getRecentRoundHistory(gameType: string, limit: number): RoundHistoryRecord[] {
  if (!db) return [];
  try {
    const rows = db
      .prepare(
        `SELECT id, game_type, completed_at, winning_selection, total_entries, total_points, winner_count, total_winning_points
         FROM round_history
         WHERE game_type = ?
         ORDER BY completed_at DESC
         LIMIT ?`,
      )
      .all(gameType, limit);

    return rows.map((row) => ({
      id: String(row.id),
      gameType: String(row.game_type),
      completedAt: Number(row.completed_at),
      winningSelection: Number(row.winning_selection),
      totalEntries: Number(row.total_entries),
      totalPoints: Number(row.total_points),
      winnerCount: Number(row.winner_count),
      totalWinningPoints: Number(row.total_winning_points),
    }));
  } catch (err) {
    console.error("[database] Failed to read round history.", err);
    return [];
  }
}

export function clearRoundHistory(gameType: string): boolean {
  if (!db) return false;
  try {
    db.prepare(`DELETE FROM round_history WHERE game_type = ?`).run(gameType);
    return true;
  } catch (err) {
    console.error("[database] Failed to clear round history.", err);
    return false;
  }
}

export function getSetting(key: string): string | null {
  if (!db) return null;
  try {
    const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key);
    return row ? String(row.value) : null;
  } catch (err) {
    console.error("[database] Failed to read setting.", err);
    return null;
  }
}

export function setSetting(key: string, value: string): boolean {
  if (!db) return false;
  try {
    db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(key, value, Date.now());
    return true;
  } catch (err) {
    console.error("[database] Failed to write setting.", err);
    return false;
  }
}
