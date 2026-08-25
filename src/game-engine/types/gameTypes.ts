export type GameType = "SPINNER" | "HORSE_RACING" | "LUCKY_CARD";

export type RoundStatus = "OPEN" | "LOCKED" | "PLAYING" | "COMPLETED";

export interface GameEntry {
  id: string;
  playerName: string;
  selection: number;
  points: number;
  createdAt: number;
}

export interface GameWinner {
  entryId: string;
  playerName: string;
  selection: number;
  points: number;
  winningPoints: number;
}

export interface GameRoundHistory {
  id: string;
  gameType: GameType;
  completedAt: number;
  winningSelection: number;
  totalEntries: number;
  totalPoints: number;
  winnerCount: number;
  totalWinningPoints: number;
}
