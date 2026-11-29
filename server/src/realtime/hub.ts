import type { SessionEndReason } from "../../../shared/protocol/index.js";

/** What services need from the realtime layer (implemented in socket.ts). */
export interface RealtimeHub {
  /** Tells the machine it was revoked/re-provisioned and drops its sockets. */
  disconnectMachine(machineId: string, reason: "TERMINAL_DISABLED" | "CREDENTIALS_ROTATED" | "LICENSE_INVALID"): void;
  /** Tells the machine its player session ended. */
  playerSessionEnded(machineId: string, reason: SessionEndReason): void;
  isMachineOnline(machineId: string): boolean;
}

export const NOOP_HUB: RealtimeHub = {
  disconnectMachine: () => undefined,
  playerSessionEnded: () => undefined,
  isMachineOnline: () => false,
};
