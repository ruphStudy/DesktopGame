import { app, safeStorage } from "electron";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { getSetting, setSetting } from "../database";
import { formatMachineIdDisplay, getAcceptedMachineIds, getMachineId } from "../license/machineId";
import { importLicenseFile, installedLicenseSummary, loadStartupLicenseStatus, reconcileTrustedTime } from "../license/licenseService";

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
    // Sprint 11: packaged builds send credentials only over HTTPS (plain http only for a local server).
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    if (app.isPackaged && u.protocol === "http:" && !local) return null;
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

/** Stable machine ID plus the live legacy fingerprint (only for machines registered before v2). */
function machineCodes(): Result<{ machineCode: string; legacyMachineCode: string }> {
  const { stable, legacy } = getAcceptedMachineIds();
  if (!stable) return { ok: false, code: "MACHINE_ID_UNAVAILABLE" };
  return { ok: true, machineCode: stable, legacyMachineCode: legacy };
}

export async function activateTerminal(activationCode: unknown): Promise<Result<{ machineName: string }>> {
  if (typeof activationCode !== "string" || activationCode.length < 4 || activationCode.length > 64) {
    return { ok: false, code: "VALIDATION_FAILED" };
  }
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, code: "SECURE_STORAGE_UNAVAILABLE" };
  const ids = machineCodes();
  if (!ids.ok) return ids;
  const res = await call("POST", "/api/v1/terminals/activate", { machineCode: ids.machineCode, legacyMachineCode: ids.legacyMachineCode, activationCode });
  if (!res.ok) return res;
  return storeCredentials(res);
}

function storeCredentials(res: { terminalId: string; terminalSecret: string; machineName?: string }): Result<{ machineName: string }> {
  setSetting(KEYS.terminalId, res.terminalId);
  setSetting(KEYS.secret, safeStorage.encryptString(res.terminalSecret).toString("base64"));
  setSetting(KEYS.machineName, res.machineName ?? "");
  tokenCache = null;
  return { ok: true, machineName: res.machineName ?? "" };
}

// ---- Unified licensing (Sprint 9B) ----
// The installed license (already verified locally by licenseService) doubles as the first-time
// activation credential; the server re-verifies signature, machine binding, operator, expiry and
// revocation. Re-provisioning a used/disabled machine still needs an activation code.
const INSTALLED_LICENSE_KEY = "license.payload";

function installedLicense(): { raw: string; licenseId: string; expiresAt: number } | null {
  const raw = getSetting(INSTALLED_LICENSE_KEY);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    return { raw, licenseId: String(p.licenseId ?? ""), expiresAt: Date.parse(p.expiresAt) || 0 };
  } catch {
    return null;
  }
}

export async function activateWithLicense(): Promise<Result<{ machineName: string }>> {
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, code: "SECURE_STORAGE_UNAVAILABLE" };
  const lic = installedLicense();
  if (!lic) return { ok: false, code: "NO_LICENSE" };
  const ids = machineCodes();
  if (!ids.ok) return ids;
  const res = await call("POST", "/api/v1/terminals/activate-license", { machineCode: ids.machineCode, legacyMachineCode: ids.legacyMachineCode, license: lic.raw });
  if (!res.ok) return res;
  return storeCredentials(res);
}

/**
 * Fetches this machine's current license from the server and, when it is newer than the installed
 * one (renewal), installs it through the existing offline importer (full local signature/machine/
 * expiry check). Returns the server-side license state.
 */
let identityChecked = false;

/**
 * One-time (per run) move of this machine's server record from the legacy fingerprint to the
 * stable ID. The server only allows it while the record is still legacy and this terminal still
 * reproduces the registered legacy code; otherwise an admin rebind is required.
 */
async function ensureStableIdentity(token: string): Promise<Result<{ result?: string }>> {
  if (identityChecked) return { ok: true };
  const ids = machineCodes();
  if (!ids.ok) return ids;
  const res = await call("POST", "/api/v1/terminals/identity", { machineCode: ids.machineCode, legacyMachineCode: ids.legacyMachineCode }, { authorization: `Bearer ${token}` });
  if (res.ok || res.code === "MACHINE_IDENTITY_MISMATCH" || res.code === "LEGACY_IDENTITY_MISMATCH") identityChecked = true;
  if (!res.ok) console.error(`[license] Machine identity migration: ${res.code}`);
  return res;
}

export async function syncLicense(): Promise<Result<{ updated: boolean; serverState: unknown; identity?: string; clockReset?: boolean }>> {
  const t = await getAccessToken();
  if (!t.ok) return t;
  const identity = await ensureStableIdentity(t.token);
  const res = await call("GET", "/api/v1/terminals/license", undefined, { authorization: `Bearer ${t.token}` });
  if (!res.ok) return res;
  // Authenticated server time: clears a false CLOCK_ROLLBACK left by an earlier wrong PC clock.
  const clockReset = typeof res.serverTime === "number" ? reconcileTrustedTime(res.serverTime).reset : false;
  const remote = res.license as { licenseId: string; expiresAt: string; content: string } | null;
  const local = installedLicense();
  const localSummary = installedLicenseSummary();
  let updated = false;
  // Install the server's license when it is a renewal (later expiry) or a same-period replacement
  // after identity migration/rebind (local copy not bound to the stable ID).
  const isReplacement = !!remote && !!local && remote.licenseId !== local.licenseId && localSummary?.boundTo !== "STABLE" && Date.parse(remote.expiresAt) >= local.expiresAt;
  if (remote && remote.licenseId !== local?.licenseId && (Date.parse(remote.expiresAt) > (local?.expiresAt ?? 0) || isReplacement)) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "gz-license-"));
    try {
      const file = path.join(dir, "renewal.license");
      writeFileSync(file, remote.content, { mode: 0o600 });
      const result = importLicenseFile(file);
      if (!result.valid) return { ok: false, code: `LICENSE_${result.error}` };
      updated = true;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return { ok: true, updated, serverState: res.state, identity: identity.ok ? (identity as { result?: string }).result : identity.code, clockReset };
}

// ---- Renewal watcher ----
const DAY_MS = 24 * 60 * 60 * 1000;
const RENEWAL_WINDOW_MS = 7 * DAY_MS;
const WATCH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 20 * 1000;

/**
 * Activated terminals check the server once shortly after start (identity migration, clock
 * recovery) and then every 6 hours while the installed license is within 7 days of expiry, in
 * grace, invalid, or not yet bound to the stable ID. `onChange` fires when a license was
 * installed or the trusted clock was reset, so windows can refresh their license state.
 */
export function startLicenseWatcher(onChange: () => void): () => void {
  let stopped = false;
  const due = () => {
    const s = installedLicenseSummary();
    if (!s || s.boundTo !== "STABLE") return true;
    if (s.expiresAtMs - Date.now() <= RENEWAL_WINDOW_MS) return true;
    return !loadStartupLicenseStatus().valid;
  };
  const run = async (force: boolean) => {
    if (stopped || !getSetting(KEYS.terminalId) || !readSecret()) return;
    if (!force && !due()) return;
    try {
      const r = await syncLicense();
      if (r.ok && (r.updated || r.clockReset)) onChange();
    } catch (e) {
      console.error("[license] Renewal check failed:", e);
    }
  };
  const first = setTimeout(() => void run(true), FIRST_CHECK_DELAY_MS);
  const timer = setInterval(() => void run(false), WATCH_INTERVAL_MS);
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(timer);
  };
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
    case "roundHistory": {
      const range = a.range ?? "today";
      if (typeof range !== "string" || !["recent", "today", "7d", "30d"].includes(range)) return { ok: false, code: "VALIDATION_FAILED" };
      const qs = new URLSearchParams({ range });
      if (a.cursor !== undefined) {
        if (!Number.isSafeInteger(a.cursor) || (a.cursor as number) <= 0) return { ok: false, code: "VALIDATION_FAILED" };
        qs.set("cursor", String(a.cursor));
      }
      if (a.limit !== undefined) {
        if (!Number.isInteger(a.limit) || (a.limit as number) < 1 || (a.limit as number) > 100) return { ok: false, code: "VALIDATION_FAILED" };
        qs.set("limit", String(a.limit));
      }
      if (a.q !== undefined && a.q !== "") {
        if (!isStr(a.q, 36) || !/^[0-9a-f-]+$/i.test(a.q)) return { ok: false, code: "VALIDATION_FAILED" };
        qs.set("q", a.q);
      }
      const h = await auth();
      if ("ok" in h) return h;
      return call("GET", `/api/v1/rounds/history?${qs.toString()}`, undefined, h);
    }
    default:
      return { ok: false, code: "UNKNOWN_OPERATION" };
  }
}
