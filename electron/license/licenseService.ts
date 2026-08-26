import fs from "fs";
import crypto from "crypto";
import { getSetting, setSetting } from "../database";
import { getMachineId, formatMachineIdDisplay, normalizeMachineId } from "./machineId";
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
}

export type LicenseErrorCode =
  | "NO_LICENSE"
  | "UNREADABLE_FILE"
  | "MALFORMED"
  | "INVALID_SIGNATURE"
  | "WRONG_MACHINE"
  | "EXPIRED"
  | "CLOCK_ROLLBACK";

export interface LicenseDetails {
  licenseId: string;
  customerId: string;
  plan: string;
  games: string[];
  expiresAt: string;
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

  return {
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

/** Stable serialization of every field except `signature`, independent of
 * how the source `.license` file ordered its JSON — this is exactly what
 * the (not-yet-built) generator tool signs, and what we re-verify here. */
function canonicalize(license: OfflineLicense): string {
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

function verifyMachineMatch(license: OfflineLicense): boolean {
  // Compare through the one shared normalizer (same one used to generate
  // and display the ID) so a hyphenated machineId copy-pasted from the
  // activation screen still matches the canonical un-hyphenated form.
  const currentMachineId = normalizeMachineId(getMachineId());
  const licenseMachineId = normalizeMachineId(license.machineId);
  const matches = currentMachineId === licenseMachineId;

  if (!matches) {
    // Machine IDs are already shown on-screen to the user (not secret), so
    // logging the normalized values — never the signature/private key — is
    // safe and is the minimal info needed to diagnose an activation report.
    console.error(
      `[license] Machine ID mismatch — license: ${licenseMachineId || "(empty)"}, this device: ${currentMachineId || "(empty)"}`,
    );
  }

  return matches;
}

function verifyNotExpired(license: OfflineLicense, now: number): boolean {
  const expiresAtMs = Date.parse(license.expiresAt);
  const issuedAtMs = Date.parse(license.issuedAt);
  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(issuedAtMs)) return false;
  if (issuedAtMs > expiresAtMs) return false;
  return now <= expiresAtMs;
}

function toDetails(license: OfflineLicense): LicenseDetails {
  return {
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
  if (!verifyMachineMatch(license)) return { valid: false, error: "WRONG_MACHINE" };
  if (rollbackDetected) return { valid: false, error: "CLOCK_ROLLBACK", license: toDetails(license) };
  if (!verifyNotExpired(license, now)) return { valid: false, error: "EXPIRED", license: toDetails(license) };
  return { valid: true, license: toDetails(license) };
}

export function getMachineIdInfo(): { machineId: string; display: string } {
  const machineId = getMachineId();
  return { machineId, display: formatMachineIdDisplay(machineId) };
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
