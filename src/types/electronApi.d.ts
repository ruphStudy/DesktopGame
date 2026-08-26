import type { GameRoundHistory, GameType } from "../game-engine/types/gameTypes";
import type { LicenseValidationResult, MachineIdInfo } from "./license";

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
  license: {
    getMachineId: () => Promise<MachineIdInfo>;
    getStatus: () => Promise<LicenseValidationResult>;
    selectFile: () => Promise<string | null>;
    import: (filePath: string) => Promise<LicenseValidationResult>;
  };
}

declare global {
  interface Window {
    api?: GameZoneApi;
  }
}

export {};
