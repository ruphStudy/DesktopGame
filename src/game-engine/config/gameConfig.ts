import { DEFAULT_ROUND_SECONDS, DEFAULT_WIN_MULTIPLIER } from "../constants/gameDefaults";
import { loadSetting, saveSetting } from "../services/persistenceService";

export interface GameConfig {
  roundDurationSeconds: number;
  winMultiplier: number;
  soundEnabled: boolean;
  autoSpinEnabled: boolean;
}

export const DEFAULT_GAME_CONFIG: GameConfig = {
  roundDurationSeconds: DEFAULT_ROUND_SECONDS,
  winMultiplier: DEFAULT_WIN_MULTIPLIER,
  soundEnabled: true,
  autoSpinEnabled: true,
};

export const ROUND_DURATION_MIN_SECONDS = 60;
export const ROUND_DURATION_MAX_SECONDS = 3600;
export const WIN_MULTIPLIER_MIN = 1;
export const WIN_MULTIPLIER_MAX = 100;

function configKey(gamePrefix: string, field: keyof GameConfig): string {
  return `${gamePrefix}.${field}`;
}

function parsePositiveInt(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback;
}

function parseBoolean(value: string | null, fallback: boolean): boolean {
  if (value === null) return fallback;
  return value === "true";
}

/** Loads a game's persisted config (e.g. gamePrefix="spinner"), filling in
 * defaults for any setting that's missing or unavailable — never throws. */
export async function loadGameConfig(gamePrefix: string): Promise<GameConfig> {
  const [roundDurationSeconds, winMultiplier, soundEnabled, autoSpinEnabled] = await Promise.all([
    loadSetting(configKey(gamePrefix, "roundDurationSeconds")),
    loadSetting(configKey(gamePrefix, "winMultiplier")),
    loadSetting(configKey(gamePrefix, "soundEnabled")),
    loadSetting(configKey(gamePrefix, "autoSpinEnabled")),
  ]);

  return {
    roundDurationSeconds: parsePositiveInt(roundDurationSeconds, DEFAULT_GAME_CONFIG.roundDurationSeconds),
    winMultiplier: parsePositiveInt(winMultiplier, DEFAULT_GAME_CONFIG.winMultiplier),
    soundEnabled: parseBoolean(soundEnabled, DEFAULT_GAME_CONFIG.soundEnabled),
    autoSpinEnabled: parseBoolean(autoSpinEnabled, DEFAULT_GAME_CONFIG.autoSpinEnabled),
  };
}

export async function saveGameConfig(gamePrefix: string, config: GameConfig): Promise<void> {
  await Promise.all([
    saveSetting(configKey(gamePrefix, "roundDurationSeconds"), String(config.roundDurationSeconds)),
    saveSetting(configKey(gamePrefix, "winMultiplier"), String(config.winMultiplier)),
    saveSetting(configKey(gamePrefix, "soundEnabled"), String(config.soundEnabled)),
    saveSetting(configKey(gamePrefix, "autoSpinEnabled"), String(config.autoSpinEnabled)),
  ]);
}

export interface GameConfigValidationErrors {
  roundDurationSeconds?: string;
  winMultiplier?: string;
}

export function validateGameConfig(input: { roundDurationSeconds: number; winMultiplier: number }): GameConfigValidationErrors {
  const errors: GameConfigValidationErrors = {};

  if (
    !Number.isFinite(input.roundDurationSeconds) ||
    input.roundDurationSeconds < ROUND_DURATION_MIN_SECONDS ||
    input.roundDurationSeconds > ROUND_DURATION_MAX_SECONDS
  ) {
    errors.roundDurationSeconds = "Round duration must be between 1 and 60 minutes.";
  }

  if (
    !Number.isFinite(input.winMultiplier) ||
    input.winMultiplier < WIN_MULTIPLIER_MIN ||
    input.winMultiplier > WIN_MULTIPLIER_MAX
  ) {
    errors.winMultiplier = "Win multiplier must be between 1 and 100.";
  }

  return errors;
}
