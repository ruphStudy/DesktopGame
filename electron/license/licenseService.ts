import fs from "fs";
import crypto from "crypto";
import { getSetting, setSetting } from "../database";
import { getAcceptedMachineIds, getMachineId, formatMachineIdDisplay, normalizeMachineId } from "./machineId";
import { LICENSE_PUBLIC_KEY_PEM } from "./publicKey";

export interface OfflineLicense {
  licenseId: string;
  customerId: string;
  machineId: string;
  issuedAt: string;
  expiresAt: string;
  plan: string;
  games: string[];
  signature: string;
  /** 2 = signed validFrom + graceDays (canonical v2). Absent/1 = legacy canonical v1. */
  formatVersion?: number;
  validFrom?: string;
  graceDays?: number;
}

export type LicenseErrorCode =
  | "NO_LICENSE"
  | "UNREADABLE_FILE"
  | "MALFORMED"
  | "INVALID_SIGNATURE"
  | "WRONG_MACHINE"
  | "EXPIRED"
  | "NOT_YET_VALID"
  | "MACHINE_ID_UNAVAILABLE"
  | "CLOCK_ROLLBACK";

export interface LicenseDetails {
  licenseId: string;
  customerId: string;
  plan: string;
  games: string[];
  expiresAt: string;
  /** Signed start (v2 licenses only). */
  validFrom?: string;
  /** Signed grace period after expiry, in days (0 = none). */
  graceDays: number;
  /** True when past expiresAt but inside the signed grace period. */
  inGrace: boolean;
  graceEndsAt?: string;
  /** Which machine identity the license is bound to on this device. */
  boundTo?: "STABLE" | "LEGACY";
}

export type LicenseValidationResult =
  | { valid: true; license: LicenseDetails }
  | { valid: false; error: LicenseErrorCode; license?: LicenseDetails };

const SETTING_KEY_PAYLOAD = "license.payload";
const SETTING_KEY_IMPORTED_AT = "license.importedAt";
const SETTING_KEY_LAST_VALIDATED_AT = "license.lastValidatedAt";
const SETTING_KEY_HIGHEST_TRUSTED_TIME = "license.trustedTime.highest";
const SETTING_KEY_LAST_RUN_AT = "license.trustedTime.lastRunAt";

// Small grace window so ordinary clock drift/NTP/DST adjustments never
// falsely trip rollback detection.
const CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_GRACE_DAYS = 30;

const REQUIRED_STRING_FIELDS: (keyof OfflineLicense)[] = [
  "licenseId",
  "customerId",
  "machineId",
  "issuedAt",
  "expiresAt",
  "plan",
  "signature",
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validates shape only (all required fields present with the right
 * primitive types) — does not check signature/machine/expiry. */
function parseLicensePayload(raw: string): OfflineLicense | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) return null;

  for (const field of REQUIRED_STRING_FIELDS) {
    if (typeof parsed[field] !== "string" || (parsed[field] as string).trim() === "") return null;
  }

  if (!Array.isArray(parsed.games) || !parsed.games.every((g) => typeof g === "string")) return null;

  const formatVersion = parsed.formatVersion === undefined ? 1 : parsed.formatVersion;
  if (formatVersion !== 1 && formatVersion !== 2) return null;
  if (formatVersion === 2) {
    if (typeof parsed.validFrom !== "string" || !Number.isFinite(Date.parse(parsed.validFrom))) return null;
    const g = parsed.graceDays;
    if (typeof g !== "number" || !Number.isInteger(g) || g < 0 || g > MAX_GRACE_DAYS) return null;
  }

  return {
    formatVersion,
    validFrom: typeof parsed.validFrom === "string" ? parsed.validFrom : undefined,
    graceDays: typeof parsed.graceDays === "number" ? parsed.graceDays : undefined,
    licenseId: parsed.licenseId as string,
    customerId: parsed.customerId as string,
    machineId: parsed.machineId as string,
    issuedAt: parsed.issuedAt as string,
    expiresAt: parsed.expiresAt as string,
    plan: parsed.plan as string,
    games: parsed.games as string[],
    signature: parsed.signature as string,
  };
}

/** Stable serialization of every signed field, independent of how the source `.license` file
 * ordered its JSON. Must stay byte-identical to tools/license-generator/canonical.js and
 * server/src/licensing/signing.ts. v2 adds formatVersion, validFrom and graceDays; because
 * formatVersion is itself signed, a v2 license cannot be downgraded to v1 (or vice versa). */
function canonicalize(license: OfflineLicense): string {
  if (license.formatVersion === 2) {
    return JSON.stringify({
      customerId: license.customerId,
      expiresAt: license.expiresAt,
      formatVersion: 2,
      games: [...license.games].sort(),
      graceDays: license.graceDays ?? 0,
      issuedAt: license.issuedAt,
      licenseId: license.licenseId,
      machineId: license.machineId,
      plan: license.plan,
      validFrom: license.validFrom,
    });
  }
  const ordered = {
    customerId: license.customerId,
    expiresAt: license.expiresAt,
    games: [...license.games].sort(),
    issuedAt: license.issuedAt,
    licenseId: license.licenseId,
    machineId: license.machineId,
    plan: license.plan,
  };
  return JSON.stringify(ordered);
}

function verifySignature(license: OfflineLicense): boolean {
  if (!LICENSE_PUBLIC_KEY_PEM) return false;
  try {
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(canonicalize(license));
    verifier.end();
    return verifier.verify(LICENSE_PUBLIC_KEY_PEM, license.signature, "base64");
  } catch {
    return false;
  }
}

/**
 * Exact match only, against the IDs this device can prove right now: the stable v2 ID, or the
 * live legacy fingerprint (so licenses issued before v2 keep working while it still matches).
 * Never a fuzzy or partial match.
 */
function verifyMachineMatch(license: OfflineLicense): "STABLE" | "LEGACY" | "UNAVAILABLE" | null {
  const { stable, legacy } = getAcceptedMachineIds();
  const licenseMachineId = normalizeMachineId(license.machineId);
  if (stable && licenseMachineId === stable) return "STABLE";
  if (licenseMachineId === legacy) return "LEGACY";
  // Machine IDs are shown on-screen (not secret); logging them helps diagnose activation reports.
  console.error(`[license] Machine ID mismatch — license: ${licenseMachineId || "(empty)"}, this device: ${stable ?? "(stable ID unavailable)"}`);
  return stable ? null : "UNAVAILABLE";
}

/** Expiry with the signed grace period (v2 only; legacy licenses have none). */
function checkPeriod(license: OfflineLicense, now: number): "OK" | "GRACE" | "EXPIRED" | "NOT_YET_VALID" {
  const expiresAtMs = Date.parse(license.expiresAt);
  const issuedAtMs = Date.parse(license.issuedAt);
  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(issuedAtMs)) return "EXPIRED";
  if (issuedAtMs > expiresAtMs) return "EXPIRED";
  if (license.formatVersion === 2) {
    const validFromMs = Date.parse(license.validFrom ?? "");
    if (!Number.isFinite(validFromMs) || validFromMs > expiresAtMs) return "EXPIRED";
    if (now < validFromMs) return "NOT_YET_VALID";
  }
  if (now <= expiresAtMs) return "OK";
  const grace = license.formatVersion === 2 ? license.graceDays ?? 0 : 0;
  return grace > 0 && now <= expiresAtMs + grace * DAY_MS ? "GRACE" : "EXPIRED";
}

function toDetails(license: OfflineLicense, extra: { inGrace?: boolean; boundTo?: "STABLE" | "LEGACY" } = {}): LicenseDetails {
  const graceDays = license.formatVersion === 2 ? license.graceDays ?? 0 : 0;
  const expiresAtMs = Date.parse(license.expiresAt);
  return {
    validFrom: license.formatVersion === 2 ? license.validFrom : undefined,
    graceDays,
    inGrace: extra.inGrace ?? false,
    graceEndsAt: graceDays > 0 && Number.isFinite(expiresAtMs) ? new Date(expiresAtMs + graceDays * DAY_MS).toISOString() : undefined,
    boundTo: extra.boundTo,
    licenseId: license.licenseId,
    customerId: license.customerId,
    plan: license.plan,
    games: license.games,
    expiresAt: license.expiresAt,
  };
}

function safeParseEpochMs(raw: string | null): number | null {
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Local trusted-time ratchet: `highestTrustedTime` only ever moves forward
 * (max of whatever was stored and the current reading). If the current
 * system time falls meaningfully behind that stored high-water mark, the
 * clock has been rolled back — we report it and deliberately do NOT advance
 * or reset the stored value, so the rollback stays detectable on every
 * subsequent check until the clock is corrected (or a fresh license is
 * imported and time moves forward again). Malformed/unreadable stored
 * values are treated as "no prior trusted time" rather than crashing.
 */
function checkAndAdvanceTrustedTime(now: number): { rollbackDetected: boolean } {
  const storedHighest = safeParseEpochMs(getSetting(SETTING_KEY_HIGHEST_TRUSTED_TIME));

  if (storedHighest !== null && now < storedHighest - CLOCK_ROLLBACK_TOLERANCE_MS) {
    return { rollbackDetected: true };
  }

  const nextHighest = storedHighest === null ? now : Math.max(storedHighest, now);
  setSetting(SETTING_KEY_HIGHEST_TRUSTED_TIME, String(nextHighest));
  setSetting(SETTING_KEY_LAST_RUN_AT, String(now));
  return { rollbackDetected: false };
}

/** Runs the full signature → machine → clock-rollback → expiry check, in
 * that order, against an already-computed `now`/rollback state so both
 * startup validation and license import share this one path. */
function validateLicenseAt(license: OfflineLicense, now: number, rollbackDetected: boolean): LicenseValidationResult {
  if (!verifySignature(license)) return { valid: false, error: "INVALID_SIGNATURE" };
  const bound = verifyMachineMatch(license);
  if (bound === "UNAVAILABLE") return { valid: false, error: "MACHINE_ID_UNAVAILABLE" };
  if (!bound) return { valid: false, error: "WRONG_MACHINE" };
  if (rollbackDetected) return { valid: false, error: "CLOCK_ROLLBACK", license: toDetails(license, { boundTo: bound }) };
  const period = checkPeriod(license, now);
  if (period === "NOT_YET_VALID") return { valid: false, error: "NOT_YET_VALID", license: toDetails(license, { boundTo: bound }) };
  if (period === "EXPIRED") return { valid: false, error: "EXPIRED", license: toDetails(license, { boundTo: bound }) };
  return { valid: true, license: toDetails(license, { inGrace: period === "GRACE", boundTo: bound }) };
}

/**
 * Clock recovery using authenticated server time (terminal token over the backend connection).
 * If this PC's clock now agrees with the server, a stale "future" high-water mark left by an
 * earlier wrong clock is reset to the real time, clearing a false CLOCK_ROLLBACK. If the local
 * clock disagrees with the server, nothing changes (a rolled-back clock is never accepted).
 */
export function reconcileTrustedTime(serverTimeMs: number): { reset: boolean; skewMs: number } {
  const now = Date.now();
  const skewMs = now - serverTimeMs;
  if (!Number.isFinite(serverTimeMs) || Math.abs(skewMs) > CLOCK_ROLLBACK_TOLERANCE_MS) return { reset: false, skewMs };
  const storedHighest = safeParseEpochMs(getSetting(SETTING_KEY_HIGHEST_TRUSTED_TIME));
  const trusted = Math.max(now, serverTimeMs);
  if (storedHighest !== null && storedHighest > trusted + CLOCK_ROLLBACK_TOLERANCE_MS) {
    setSetting(SETTING_KEY_HIGHEST_TRUSTED_TIME, String(trusted));
    setSetting(SETTING_KEY_LAST_RUN_AT, String(now));
    console.warn(`[license] Trusted-time mark ${new Date(storedHighest).toISOString()} was ahead of server time; reset.`);
    return { reset: true, skewMs };
  }
  return { reset: false, skewMs };
}

/** Machine binding + expiry of the installed license, for renewal scheduling (no side effects). */
export function installedLicenseSummary(): { licenseId: string; expiresAtMs: number; boundTo: "STABLE" | "LEGACY" | null } | null {
  const raw = getSetting(SETTING_KEY_PAYLOAD);
  const license = raw ? parseLicensePayload(raw) : null;
  if (!license) return null;
  const { stable, legacy } = getAcceptedMachineIds();
  const id = normalizeMachineId(license.machineId);
  return { licenseId: license.licenseId, expiresAtMs: Date.parse(license.expiresAt) || 0, boundTo: stable && id === stable ? "STABLE" : id === legacy ? "LEGACY" : null };
}

export function getMachineIdInfo(): { machineId: string; display: string; available: boolean } {
  const machineId = getMachineId();
  return { machineId, display: machineId ? formatMachineIdDisplay(machineId) : "Unavailable", available: !!machineId };
}

/** Re-validates whatever license is currently persisted (called on every
 * app launch) — never trusts a cached "was valid" flag. Updates
 * `lastValidatedAt` on success. */
export function loadStartupLicenseStatus(): LicenseValidationResult {
  const now = Date.now();
  const { rollbackDetected } = checkAndAdvanceTrustedTime(now);

  const raw = getSetting(SETTING_KEY_PAYLOAD);
  if (!raw) return { valid: false, error: "NO_LICENSE" };

  const license = parseLicensePayload(raw);
  if (!license) return { valid: false, error: "MALFORMED" };

  const result = validateLicenseAt(license, now, rollbackDetected);
  if (result.valid) {
    setSetting(SETTING_KEY_LAST_VALIDATED_AT, new Date(now).toISOString());
  }
  return result;
}

/** Reads, parses, verifies, and — only if fully valid — persists the
 * license file at `filePath`, replacing any previously saved one. Leaves
 * the existing saved license/state completely untouched if this one fails
 * validation (including when blocked by a detected clock rollback). */
export function importLicenseFile(filePath: string): LicenseValidationResult {
  const now = Date.now();
  const { rollbackDetected } = checkAndAdvanceTrustedTime(now);

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf-8");
  } catch {
    return { valid: false, error: "UNREADABLE_FILE" };
  }

  const license = parseLicensePayload(raw);
  if (!license) return { valid: false, error: "MALFORMED" };

  const result = validateLicenseAt(license, now, rollbackDetected);
  if (result.valid) {
    const nowIso = new Date(now).toISOString();
    setSetting(SETTING_KEY_PAYLOAD, raw);
    setSetting(SETTING_KEY_IMPORTED_AT, nowIso);
    setSetting(SETTING_KEY_LAST_VALIDATED_AT, nowIso);
  }
  return result;
}
