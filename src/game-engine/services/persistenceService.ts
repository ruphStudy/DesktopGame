import type { GameRoundHistory, GameType } from "../types/gameTypes";

function hasHistoryApi(): boolean {
  return typeof window !== "undefined" && !!window.api?.history;
}

function hasSettingsApi(): boolean {
  return typeof window !== "undefined" && !!window.api?.settings;
}

/**
 * Thin wrapper around the secure `window.api` bridge exposed by the preload
 * script. Every call is defensive: if the Electron API isn't available
 * (e.g. running the renderer standalone in a browser during development)
 * or an IPC call fails, these resolve to safe no-ops/defaults instead of
 * throwing — persistence is a durability nice-to-have, never a hard
 * dependency for gameplay.
 */
export async function persistRoundHistory(record: GameRoundHistory): Promise<void> {
  if (!hasHistoryApi()) return;
  try {
    await window.api!.history.save(record);
  } catch (err) {
    console.error("[persistenceService] Failed to persist round history.", err);
  }
}

export async function loadRecentRoundHistory(gameType: GameType, limit: number): Promise<GameRoundHistory[]> {
  if (!hasHistoryApi()) return [];
  try {
    return await window.api!.history.getRecent(gameType, limit);
  } catch (err) {
    console.error("[persistenceService] Failed to load round history.", err);
    return [];
  }
}

export async function clearPersistedRoundHistory(gameType: GameType): Promise<void> {
  if (!hasHistoryApi()) return;
  try {
    await window.api!.history.clear(gameType);
  } catch (err) {
    console.error("[persistenceService] Failed to clear round history.", err);
  }
}

export async function loadSetting(key: string): Promise<string | null> {
  if (!hasSettingsApi()) return null;
  try {
    return await window.api!.settings.get(key);
  } catch (err) {
    console.error("[persistenceService] Failed to load setting.", err);
    return null;
  }
}

export async function saveSetting(key: string, value: string): Promise<void> {
  if (!hasSettingsApi()) return;
  try {
    await window.api!.settings.set(key, value);
  } catch (err) {
    console.error("[persistenceService] Failed to save setting.", err);
  }
}
