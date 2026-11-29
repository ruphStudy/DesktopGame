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
    /** Optional: absent in older preload builds. Returns an unsubscribe function. */
    onChanged?: (cb: () => void) => () => void;
  };
  /** Online terminal (Sprint 7). Optional: absent in older preload builds. */
  terminal?: TerminalApi;
  /** Operator Dashboard window (Sprint 9A). Optional: absent in older preload builds. */
  dashboard?: { open: () => Promise<{ ok: boolean }> };
}

export type IpcResult<T> = ({ ok: true } & T) | { ok: false; code: string; message?: string };

export interface TerminalStatus {
  backendUrl: string;
  machineId: string;
  machineIdDisplay: string;
  activated: boolean;
  terminalId: string | null;
  machineName: string | null;
  encryptionAvailable: boolean;
}

export interface TerminalApi {
  getStatus: () => Promise<TerminalStatus>;
  setBackendUrl: (url: string) => Promise<IpcResult<{ backendUrl: string }>>;
  activate: (activationCode: string) => Promise<IpcResult<{ machineName: string }>>;
  getToken: (force?: boolean) => Promise<IpcResult<{ token: string; expiresAt: number; refreshAfter: number }>>;
  deactivate: () => Promise<IpcResult<object>>;
  request: (op: "playerLogin" | "playerLogout" | "wallet" | "rules" | "verification", args?: unknown) => Promise<IpcResult<any>>;
  /** Sprint 9B: first activation using the installed machine license (optional in older preloads). */
  activateWithLicense?: () => Promise<IpcResult<{ machineName: string }>>;
  /** Sprint 9B: installs a renewed license from the server; returns the server-side license state. */
  syncLicense?: () => Promise<IpcResult<{ updated: boolean; serverState: { valid: boolean; reason?: string; expiresAt?: string } }>>;
}

declare global {
  interface Window {
    api?: GameZoneApi;
  }
}

export {};
