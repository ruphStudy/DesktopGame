// Same-origin JSON client for the Fastify API (session cookie is httpOnly).

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

let onUnauthorized: () => void = () => undefined;
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

export async function api<T = any>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/auth/login")) onUnauthorized();
    throw new ApiError(res.status, json.code ?? `HTTP_${res.status}`, json.message ?? json.code ?? res.statusText, json);
  }
  return json as T;
}

export const ERROR_TEXT: Record<string, string> = {
  INVALID_CREDENTIALS: "Email or password is incorrect.",
  ACCOUNT_LOCKED: "Too many failed attempts. Try again later.",
  NOT_AUTHENTICATED: "Please sign in.",
  FORBIDDEN: "You do not have permission for this action.",
  NOT_FOUND: "Not found (or not assigned to you).",
  PLAYER_EXISTS: "That player code is already in use.",
  VALIDATION_FAILED: "Please check the highlighted values.",
  LICENSE_SIGNING_UNAVAILABLE: "License signing key is not configured on the server.",
  MACHINE_OWNED_BY_OTHER_OPERATOR: "That machine is registered to a different operator.",
  LICENSE_ALREADY_REVOKED: "That license is already revoked.",
  LICENSE_UNLINKED: "Register the machine before renewing this license.",
  OPERATOR_INACTIVE: "That operator is inactive.",
};

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return ERROR_TEXT[e.code] ?? e.message;
  return e instanceof Error ? e.message : String(e);
}

// ---- Shared types (subset of server responses) ----
export interface Totals {
  bet: number;
  won: number;
  retained: number;
  payoutPct: number | null;
  retentionPct: number | null;
}
export interface User {
  userId: string;
  email: string;
  role: "ADMIN" | "OPERATOR";
  operatorId: string | null;
}
export interface Machine {
  id: string;
  machineCode: string;
  name: string;
  operatorId: string;
  status: "PENDING" | "ACTIVE" | "DISABLED";
  isOnline: boolean;
  activatedAt: string | null;
  lastSeenAt: string | null;
  disabledAt: string | null;
  createdAt: string;
  /** 1 = legacy hardware fingerprint, 2 = stable OS machine ID. */
  identityVersion?: number;
  identityMigratedAt?: string | null;
}
export interface Warmup {
  active: boolean;
  completedAt: string | null;
  roundsDone: number;
  roundsRequired: number;
  volumeDone: number;
  volumeRequired: number;
  progress: number;
}
export interface MachineCumulative {
  machineId: string;
  name: string;
  operatorId: string;
  cumulative: Totals;
  band: string;
  roundsWithBets: number;
  warmup: Warmup;
}
export interface Player {
  id: string;
  playerCode: string;
  displayName: string;
  operatorId: string;
  active: boolean;
  lockedUntil: string | null;
  balance: number;
  createdAt: string;
}
export interface RoundSnapshot {
  roundId: string;
  roundNumber: number;
  phase: string;
  opensAt: number;
  locksAt: number;
  resolvesAt: number;
  spinStartAt: number | null;
  spinEndsAt: number | null;
  winningNumber: number | null;
  ruleVersion: number;
  configVersion: number;
}
