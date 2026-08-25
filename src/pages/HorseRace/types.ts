export interface HorseRaceEntry {
  id: string;
  playerName: string;
  horse: number;
  points: number;
  createdAt: number;
}

export const HORSE_COUNT = 10;
export const HORSES = Array.from({ length: HORSE_COUNT }, (_, i) => i + 1);
