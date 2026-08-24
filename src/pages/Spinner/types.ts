export interface SpinnerEntry {
  id: string;
  playerName: string;
  number: number;
  points: number;
  createdAt: number;
}

export type RoundStatus = "OPEN" | "LOCKED";

export interface WinnerResult {
  entryId: string;
  playerName: string;
  points: number;
  winningPoints: number;
}

export const DEFAULT_ROUND_SECONDS = 600;
export const WIN_MULTIPLIER = 5;
export const MAX_HISTORY_ENTRIES = 10;
export const CELEBRATION_DURATION_MS = 3000;

export interface SpinnerRoundHistory {
  id: string;
  completedAt: number;
  winningNumber: number;
  totalEntries: number;
  totalPoints: number;
  winnerCount: number;
  totalWinningPoints: number;
}
