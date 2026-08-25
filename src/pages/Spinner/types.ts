import { DEFAULT_ROUND_SECONDS, DEFAULT_WIN_MULTIPLIER, MAX_HISTORY_ITEMS } from "../../game-engine/constants/gameDefaults";
import type { RoundStatus, GameWinner, GameRoundHistory } from "../../game-engine/types/gameTypes";

export interface SpinnerEntry {
  id: string;
  playerName: string;
  number: number;
  points: number;
  createdAt: number;
}

// Spinner only ever uses OPEN/LOCKED; the wider union comes from the shared
// engine model so other games (which also use PLAYING/COMPLETED) share the
// same type.
export type { RoundStatus };

// Structurally identical to Spinner's previous local WinnerResult/history
// shapes, now backed by the shared engine models.
export type WinnerResult = GameWinner;
export type SpinnerRoundHistory = GameRoundHistory;

export { DEFAULT_ROUND_SECONDS };
export const WIN_MULTIPLIER = DEFAULT_WIN_MULTIPLIER;
export const MAX_HISTORY_ENTRIES = MAX_HISTORY_ITEMS;
export const CELEBRATION_DURATION_MS = 3000;
