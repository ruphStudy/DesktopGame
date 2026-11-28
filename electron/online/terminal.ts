import { safeStorage } from "electron";
import { getSetting, setSetting } from "../database";
import { formatMachineIdDisplay, getMachineId } from "../license/machineId";

// Online terminal credentials (Sprint 7). Main process only.
// - The terminal secret is encrypted with Electron safeStorage (OS keychain/DPAPI) and stored
//   in the local settings table; it never crosses IPC to the renderer.
// - The renderer only receives short-lived access tokens and whitelisted API results.
// - Changing the backend URL wipes the credentials (they are only ever sent to the URL they
//   were issued by).

const KEYS = {
  backendUrl: "online.backendUrl",
  terminalId: "online.terminal.id",
  secret: "online.terminal.secretEnc",
  machineName: "online.terminal.name",
} as const;

const DEFAULT_BACKEND_URL = "http://localhost:4000";
const REQUEST_TIMEOUT_MS = 8000;

export type Result<T> = ({ ok: true } & T) | { ok: false; code: string; message?: string };

export interface TerminalStatus {
  backendUrl: string;
  machineId: string;
  machineIdDisplay: string;
  activated: boolean;
  terminalId: string | null;
  machineName: string | null;
  encryptionAvailable: boolean;
}

let tokenCache: { token: string; expiresAt: number; refreshAfter: number } | null = null;

function normalizeUrl(url: string): string | null {
  try {
    const u = new URL(url.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function getBackendUrl(): string {
  return normalizeUrl(getSetting(KEYS.backendUrl) || process.env.GAMEZONE_BACKEND_URL || "") ?? DEFAULT_BACKEND_URL;
}

function readSecret(): string | null {
  const enc = getSetting(KEYS.secret);
  if (!enc || !safeStorage.isEncryptionAvailable()) return null;
  try {
    return safeStorage.decryptString(Buffer.from(enc, "base64"));
  } catch {
    return null;
  }
}

function clearCredentials(): void {
  setSetting(KEYS.terminalId, "");
  setSetting(KEYS.secret, "");
  setSetting(KEYS.machineName, "");
  tokenCache = null;
}

export function getTerminalStatus(): TerminalStatus {
  const machineId = getMachineId();
  const terminalId = getSetting(KEYS.terminalId) || null;
  return {
    backendUrl: getBackendUrl(),
    machineId,
    machineIdDisplay: formatMachineIdDisplay(machineId),
    activated: !!terminalId && !!getSetting(KEYS.secret),
    terminalId,
    machineName: getSetting(KEYS.machineName) || null,
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
  };
}

export function setBackendUrl(url: unknown): Result<{ backendUrl: string }> {
  const normalized = typeof url === "string" ? normalizeUrl(url) : null;
  if (!normalized) return { ok: false, code: "INVALID_URL" };
  if (normalized !== getBackendUrl()) {
    clearCredentials(); // credentials belong to the old backend
    setSetting(KEYS.backendUrl, normalized);
  }
  return { ok: true, backendUrl: normalized };
}

export function deactivateLocally(): Result<object> {
  clearCredentials();
  return { ok: true };
}

async function call(method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Result<any>> {
  try {
    const res = await fetch(getBackendUrl() + path, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    if (!res.ok) return { ok: false, code: String(json.code ?? `HTTP_${res.status}`), message: json.message, ...json };
    return { ok: true, ...json };
  } catch {
    return { ok: false, code: "NETWORK_ERROR" };
  }
}

export async function activateTerminal(activationCode: unknown): Promise<Result<{ machineName: string }>> {
  if (typeof activationCode !== "string" || activationCode.length < 4 || activationCode.length > 64) {
    return { ok: false, code: "VALIDATION_FAILED" };
  }
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, code: "SECURE_STORAGE_UNAVAILABLE" };
  const res = await call("POST", "/api/v1/terminals/activate", { machineCode: getMachineId(), activationCode });
  if (!res.ok) return res;
  setSetting(KEYS.terminalId, res.terminalId);
  setSetting(KEYS.secret, safeStorage.encryptString(res.terminalSecret).toString("base64"));
  setSetting(KEYS.machineName, res.machineName ?? "");
  tokenCache = null;
  return { ok: true, machineName: res.machineName };
}

/** Short-lived access token for the renderer; renewed from the stored secret when due. */
export async function getAccessToken(force: unknown = false): Promise<Result<{ token: string; expiresAt: number; refreshAfter: number }>> {
  // force: re-check with the server (e.g. after a terminal:disabled push) instead of using the cache.
  if (force !== true && tokenCache && Date.now() < tokenCache.refreshAfter) return { ok: true, ...tokenCache };
  const terminalId = getSetting(KEYS.terminalId);
  const secret = readSecret();
  if (!terminalId || !secret) return { ok: false, code: "NOT_ACTIVATED" };
  const res = await call("POST", "/api/v1/terminals/token", { terminalId, terminalSecret: secret });
  if (!res.ok) {
    if (res.code === "INVALID_CREDENTIALS" || res.code === "TERMINAL_DISABLED") {
      clearCredentials(); // revoked or re-provisioned: activation required
      return { ok: false, code: res.code === "TERMINAL_DISABLED" ? "TERMINAL_DISABLED" : "NOT_ACTIVATED" };
    }
    return res;
  }
  tokenCache = { token: res.token, expiresAt: res.expiresAt, refreshAfter: res.refreshAfter };
  return { ok: true, ...tokenCache };
}

const SESSION_HEADER = "x-player-session";
const isStr = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Whitelisted backend calls for the renderer (no generic proxy). Terminal token added here. */
export async function terminalRequest(op: unknown, args: unknown): Promise<Result<any>> {
  const a = (args ?? {}) as Record<string, unknown>;
  const auth = async (): Promise<Record<string, string> | Result<never>> => {
    const t = await getAccessToken();
    return t.ok ? { authorization: `Bearer ${t.token}` } : t;
  };
  switch (op) {
    case "playerLogin": {
      if (!isStr(a.playerCode, 64) || !isStr(a.pin, 16)) return { ok: false, code: "VALIDATION_FAILED" };
      const h = await auth();
      if ("ok" in h) return h;
      return call("POST", "/api/v1/players/login", { playerCode: a.playerCode, pin: a.pin }, h);
    }
    case "playerLogout": {
      if (!isStr(a.sessionToken)) return { ok: false, code: "VALIDATION_FAILED" };
      const h = await auth();
      if ("ok" in h) return h;
      return call("POST", "/api/v1/players/logout", undefined, { ...h, [SESSION_HEADER]: a.sessionToken });
    }
    case "wallet": {
      if (!isStr(a.sessionToken)) return { ok: false, code: "VALIDATION_FAILED" };
      const h = await auth();
      if ("ok" in h) return h;
      return call("GET", "/api/v1/players/me/wallet", undefined, { ...h, [SESSION_HEADER]: a.sessionToken });
    }
    case "rules":
      return call("GET", "/api/v1/spinner/rules");
    case "verification": {
      if (!isStr(a.roundId, 64) || !/^[0-9a-f-]{36}$/i.test(a.roundId)) return { ok: false, code: "VALIDATION_FAILED" };
      return call("GET", `/api/v1/rounds/${a.roundId}/verification`);
    }
    default:
      return { ok: false, code: "UNKNOWN_OPERATION" };
  }
}
