import type { GameType, GameWinner, GameRoundHistory } from "../types/gameTypes";

export function generateEntryId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function calculateTotalPoints<T extends { points: number }>(entries: T[]): number {
  return entries.reduce((sum, entry) => sum + entry.points, 0);
}

/**
 * Matches entries against a winning condition and computes each winner's
 * payout. Takes accessor callbacks instead of assuming a fixed field name
 * (e.g. "number", "horseNumber", "cardIndex") so it stays reusable across
 * different games without forcing a shared entry shape.
 */
export function calculateWinners<T extends { id: string; playerName: string; points: number }>(
  entries: T[],
  isWinningEntry: (entry: T) => boolean,
  getSelection: (entry: T) => number,
  multiplier: number,
): GameWinner[] {
  return entries.filter(isWinningEntry).map((entry) => ({
    entryId: entry.id,
    playerName: entry.playerName,
    selection: getSelection(entry),
    points: entry.points,
    winningPoints: entry.points * multiplier,
  }));
}

export function createRoundHistory(params: {
  gameType: GameType;
  winningSelection: number;
  totalEntries: number;
  totalPoints: number;
  winners: GameWinner[];
}): GameRoundHistory {
  return {
    id: generateEntryId(),
    gameType: params.gameType,
    completedAt: Date.now(),
    winningSelection: params.winningSelection,
    totalEntries: params.totalEntries,
    totalPoints: params.totalPoints,
    winnerCount: params.winners.length,
    totalWinningPoints: calculateTotalPoints(params.winners.map((w) => ({ points: w.winningPoints }))),
  };
}
