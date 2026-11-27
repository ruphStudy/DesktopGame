// Shared wire protocol for Online Spinner: imported by server/ and src/online/ only.
// Source of truth: docs/sprint-01-architecture-and-isolation.md §7.
// Types and constants only, no runtime logic.

export const PROTOCOL_VERSION = 1;

// ---------- Round ----------

export type RoundPhase = "OPEN" | "LOCKED" | "RESOLVING" | "SPINNING" | "SETTLED";

export interface RoundSnapshot {
  roundId: string;
  roundNumber: number;
  phase: RoundPhase;
  opensAt: number; // server epoch ms
  locksAt: number;
  spinStartAt: number | null;
  spinEndsAt: number | null;
  winningNumber: number | null; // null until SPINNING
  configVersion: number;
  ruleVersion: number;
}

export interface PublicConfig {
  configVersion: number;
  ruleVersion: number;
  multiplier: number; // 9
  numbers: { min: number; max: number }; // 1..10
  roundSeconds: number; // default 900
  minBet: number;
  maxBetPerNumber: number;
  maxBetPerRound: number;
}

// ---------- Bets & wallet ----------

export type BetStatus = "ACTIVE" | "CANCELLED" | "WON" | "LOST";

export interface BetDto {
  betId: string;
  requestId: string;
  roundId: string;
  number: number;
  points: number;
  status: BetStatus;
  createdAt: number;
}

export interface WinDto {
  betId: string;
  number: number;
  points: number;
  winningPoints: number;
}

export interface WalletBalance {
  balance: number;
}

/** Status of a client request after reconnect (§7.6). */
export type RequestStatus =
  | { requestId: string; state: "CONFIRMED"; bet?: BetDto; balance: number }
  | { requestId: string; state: "REJECTED"; code: ErrorCode }
  | { requestId: string; state: "UNKNOWN" };

// ---------- Errors ----------

export type ErrorCode =
  | "ROUND_NOT_OPEN"
  | "ROUND_EXPIRED"
  | "ROUND_MISMATCH"
  | "INVALID_NUMBER"
  | "INVALID_POINTS"
  | "LIMIT_EXCEEDED"
  | "INSUFFICIENT_BALANCE"
  | "BET_NOT_FOUND"
  | "PLAYER_REQUIRED"
  | "SESSION_EXPIRED"
  | "TERMINAL_DISABLED"
  | "NOT_AUTHENTICATED"
  | "VALIDATION_FAILED";

export type Ack<T> = ({ ok: true } & T) | { ok: false; code: ErrorCode; message?: string };

// ---------- Socket.IO namespaces & events ----------

export const NAMESPACES = {
  terminal: "/terminal",
  dashboard: "/dashboard",
} as const;

/** Client → server (all acknowledged). */
export const C2S = {
  clockPing: "clock:ping",
  stateSync: "state:sync",
  playerAttach: "player:attach",
  playerDetach: "player:detach",
  betPlace: "bet:place",
  betCancel: "bet:cancel",
  betClear: "bet:clear",
  betStatus: "bet:status",
} as const;

/** Server → client. */
export const S2C = {
  roundState: "round:state",
  roundOpened: "round:opened",
  roundLocked: "round:locked",
  roundResult: "round:result",
  roundSettled: "round:settled",
  walletBalance: "wallet:balance",
  historyUpdate: "history:update",
  configUpdate: "config:update",
  sessionEnded: "session:ended",
} as const;

export const DASHBOARD_S2C = {
  roundState: "round:state",
  machineStatus: "machine:status",
  machineTotals: "machine:totals",
} as const;

// ---------- Payloads ----------

export interface ClockPingReq { t0: number }
export interface ClockPingRes { t0: number; serverTime: number }

export interface StateSyncRes {
  round: RoundSnapshot;
  myBets: BetDto[];
  balance: number | null; // null when no player attached
  lastResult: { roundId: string; winningNumber: number } | null;
  history: number[]; // recent winning numbers, newest first
  config: PublicConfig;
  serverTime: number;
}

export interface PlayerAttachReq { sessionToken: string }

export interface BetPlaceReq { requestId: string; roundId: string; number: number; points: number }
export interface BetCancelReq { requestId: string; betId: string }
export interface BetClearReq { requestId: string; roundId: string }
export interface BetMutationRes { bet?: BetDto; balance: number }

export interface BetStatusReq { requestIds: string[] }
export interface BetStatusRes { statuses: RequestStatus[] }

export interface RoundOpenedEvt { roundId: string; roundNumber: number; opensAt: number; locksAt: number }
export interface RoundLockedEvt { roundId: string }
export interface RoundResultEvt {
  roundId: string;
  winningNumber: number;
  spinStartAt: number;
  spinDurationMs: number;
  ruleVersion: number;
}
export interface RoundSettledEvt { roundId: string; winningNumber: number; myWins: WinDto[]; balance: number | null }
export interface SessionEndedEvt { reason: "LOGOUT" | "IDLE_TIMEOUT" | "LOGGED_IN_ELSEWHERE" | "DISABLED" }
