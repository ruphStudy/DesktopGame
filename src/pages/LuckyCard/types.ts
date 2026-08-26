export interface LuckyCardEntry {
  id: string;
  playerName: string;
  card: number;
  points: number;
  createdAt: number;
}

export const CARD_COUNT = 10;
export const CARDS = Array.from({ length: CARD_COUNT }, (_, i) => i);
