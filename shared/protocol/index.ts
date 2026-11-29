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
  locksAt: number; // bidding closes (countdown target)
  resolvesAt: number; // LOCKED → RESOLVING
  spinStartAt: number | null;
  spinEndsAt: number | null;
  settledAt: number | null;
  winningNumber: number | null; // null until SPINNING
  seedCommitment: string | null; // SHA-256 of the round's secret seed, published at open (fairness check)
  configVersion: number;
  ruleVersion: number;
}

/** `round:state` payload: shared snapshot (no bid data) + server time for countdown sync. */
export interface RoundStateEvt { round: RoundSnapshot; serverTime: number }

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
  | { requestId: string; state: "CONFIRMED"; bet?: BetDto; cancelled?: BetDto[]; balance: number }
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
  | "LICENSE_INVALID"
  | "NOT_AUTHENTICATED"
  | "INVALID_CREDENTIALS"
  | "PLAYER_LOCKED"
  | "TOKEN_EXPIRED"
  | "FORBIDDEN"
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
  authRefresh: "auth:refresh",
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
  authExpired: "auth:expired",
  terminalDisabled: "terminal:disabled",
  connectionReplaced: "connection:replaced",
} as const;

export const DASHBOARD_S2C = {
  roundState: "round:state",
  machineStatus: "machine:status",
  machineTotals: "machine:totals",
} as const;

// ---------- Payloads ----------

export interface ClockPingReq { t0: number }
export interface ClockPingRes { t0: number; serverTime: number }

export interface PlayerInfo { playerId: string; playerCode: string; displayName: string }

export interface StateSyncRes {
  machine: { machineId: string; name: string };
  player: PlayerInfo | null;
  round: RoundSnapshot | null; // null until round scheduling exists (Sprint 4)
  myBets: BetDto[];
  balance: number | null; // null when no player attached
  lastResult: { roundId: string; winningNumber: number } | null;
  history: number[]; // recent winning numbers, newest first
  config: PublicConfig;
  serverTime: number;
}

export interface PlayerAttachReq { sessionToken: string }
export interface PlayerAttachRes { player: PlayerInfo; balance: number }
export interface AuthRefreshReq { token: string }
export interface AuthRefreshRes { expiresAt: number }

// ---------- REST contracts (/api/v1) ----------

export interface TerminalActivateReq { machineCode: string; activationCode: string }
export interface TerminalActivateRes { terminalId: string; terminalSecret: string; machineName: string }
export interface TerminalTokenReq { terminalId: string; terminalSecret: string }
export interface TerminalTokenRes { token: string; expiresAt: number; refreshAfter: number }
export interface PlayerLoginReq { playerCode: string; pin: string }
export interface PlayerLoginRes { sessionToken: string; player: PlayerInfo; balance: number; idleTimeoutSeconds: number }
export interface WalletRes {
  balance: number;
  transactions: { id: number; type: string; amount: number; balanceAfter: number; createdAt: string }[];
}

export interface BetPlaceReq { requestId: string; roundId: string; number: number; points: number }
export interface BetCancelReq { requestId: string; betId: string }
export interface BetClearReq { requestId: string; roundId: string }
export interface BetMutationRes { bet?: BetDto; cancelled?: BetDto[]; balance: number }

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
/** GET /api/v1/rounds/history — settled rounds, newest first, days in the accounting timezone. */
export type RoundHistoryRange = "today" | "7d" | "30d";
export interface RoundHistoryItem { roundId: string; roundNumber: number; winningNumber: number; settledAt: number; accountDay: string }
export interface RoundHistoryRes { timeZone: string; range: RoundHistoryRange | "recent"; items: RoundHistoryItem[]; nextCursor: number | null }
export interface RoundSettledEvt { roundId: string; winningNumber: number; myWins: WinDto[]; balance: number | null }
export type SessionEndReason = "LOGOUT" | "IDLE_TIMEOUT" | "LOGGED_IN_ELSEWHERE" | "REPLACED" | "DISABLED";
export interface SessionEndedEvt { reason: SessionEndReason }
export interface MachineStatusEvt { machineId: string; operatorId: string; online: boolean; lastSeenAt: number }
