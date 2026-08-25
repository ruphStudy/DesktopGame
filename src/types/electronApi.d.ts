import type { GameRoundHistory, GameType } from "../game-engine/types/gameTypes";

export interface GameZoneApi {
  history: {
    save: (record: GameRoundHistory) => Promise<boolean>;
    getRecent: (gameType: GameType, limit: number) => Promise<GameRoundHistory[]>;
    clear: (gameType: GameType) => Promise<boolean>;
  };
  settings: {
    get: (key: string) => Promise<string | null>;
    set: (key: string, value: string) => Promise<boolean>;
  };
}

declare global {
  interface Window {
    api?: GameZoneApi;
  }
}

export {};
