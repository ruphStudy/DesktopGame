import crypto from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DESKTOP_LICENSE_PUBLIC_KEY_PEM } from "./publicKey.js";

// RSA-SHA256 (PKCS#1 v1.5) over canonicalize(), base64. Must stay byte-identical to
// canonicalize() in electron/license/licenseService.ts and tools/license-generator/canonical.js.
// Format v1 (legacy): validFrom unsigned. Format v2: formatVersion, validFrom and graceDays are
// signed; formatVersion itself is signed, so v2 cannot be downgraded to v1.

export const VALID_GAMES = ["SPINNER", "HORSE_RACING", "LUCKY_CARD"] as const;
/** Plan ids carried over from GameLicence (pricing is not used here). */
export const PLANS = {
  BASIC: { name: "Basic", games: [...VALID_GAMES] },
  STANDARD: { name: "Standard", games: [...VALID_GAMES] },
  PREMIUM: { name: "Premium", games: [...VALID_GAMES] },
} as const;
export type PlanId = keyof typeof PLANS;

export interface SignedLicenseFields {
  licenseId: string;
  customerId: string;
  machineId: string;
  issuedAt: string;
  expiresAt: string;
  plan: string;
  games: string[];
  formatVersion?: 1 | 2;
  /** Signed in v2 only. */
  validFrom?: string;
  /** Signed in v2 only (0..MAX_GRACE_DAYS). */
  graceDays?: number;
}

export const MAX_GRACE_DAYS = 30;

export interface LicenseFile extends SignedLicenseFields {
  signature: string;
  customerName?: string;
  validFrom?: string;
  operatorId?: string; // unsigned convenience field (Sprint 9B); association is enforced server-side
  [extra: string]: unknown;
}

export function canonicalize(l: SignedLicenseFields): string {
  if (l.formatVersion === 2) {
    return JSON.stringify({
      customerId: l.customerId,
      expiresAt: l.expiresAt,
      formatVersion: 2,
      games: [...l.games].sort(),
      graceDays: l.graceDays ?? 0,
      issuedAt: l.issuedAt,
      licenseId: l.licenseId,
      machineId: l.machineId,
      plan: l.plan,
      validFrom: l.validFrom,
    });
  }
  return JSON.stringify({
    customerId: l.customerId,
    expiresAt: l.expiresAt,
    games: [...l.games].sort(),
    issuedAt: l.issuedAt,
    licenseId: l.licenseId,
    machineId: l.machineId,
    plan: l.plan,
  });
}

export function normalizeMachineId(v: string): string {
  return v.trim().toUpperCase().replace(/-/g, "");
}

/** Same calendar-month arithmetic as GameLicence / the generator (clamps Jan 31 + 1 → Feb 28/29). */
export function addMonthsClamped(baseMs: number, months: number): number {
  const d = new Date(baseMs);
  const y = d.getUTCFullYear();
  const target = d.getUTCMonth() + months;
  const last = new Date(Date.UTC(y, target + 1, 0)).getUTCDate();
  return Date.UTC(y, target, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

/** Shape check identical to the desktop parser (required non-empty strings + string[] games). */
export function parseLicenseFile(raw: string): LicenseFile | null {
  let p: unknown;
  try {
    p = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof p !== "object" || p === null || Array.isArray(p)) return null;
  const o = p as Record<string, unknown>;
  for (const f of ["licenseId", "customerId", "machineId", "issuedAt", "expiresAt", "plan", "signature"]) {
    if (typeof o[f] !== "string" || !(o[f] as string).trim()) return null;
  }
  if (!Array.isArray(o.games) || !o.games.every((g) => typeof g === "string")) return null;
  const fv = o.formatVersion === undefined ? 1 : o.formatVersion;
  if (fv !== 1 && fv !== 2) return null;
  if (fv === 2) {
    if (typeof o.validFrom !== "string" || !Number.isFinite(Date.parse(o.validFrom))) return null;
    if (typeof o.graceDays !== "number" || !Number.isInteger(o.graceDays) || o.graceDays < 0 || o.graceDays > MAX_GRACE_DAYS) return null;
  }
  return o as LicenseFile;
}

/**
 * Signing-key hygiene (Sprint 11): the private key must be a regular file outside this repository,
 * and on POSIX not readable by group/others (chmod 600).
 */
export function assertKeyFileSafe(keyPath: string): void {
  const abs = path.resolve(keyPath);
  let st;
  try {
    st = statSync(abs);
  } catch {
    throw new Error("LICENSE_PRIVATE_KEY_PATH does not exist");
  }
  if (!st.isFile()) throw new Error("LICENSE_PRIVATE_KEY_PATH is not a regular file");
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++, dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, "electron")) && existsSync(path.join(dir, "server"))) {
      if (abs.startsWith(dir + path.sep)) throw new Error("LICENSE_PRIVATE_KEY_PATH must be outside the repository");
      break;
    }
  }
  if (process.platform !== "win32" && (st.mode & 0o077) !== 0) throw new Error("LICENSE_PRIVATE_KEY_PATH must not be readable by group/others (chmod 600)");
}

export class LicenseSigner {
  private constructor(
    private readonly privateKey: crypto.KeyObject | null,
    private readonly publicKey: crypto.KeyObject,
    /** Format used for newly signed licenses (LICENSE_FORMAT_VERSION). */
    readonly formatVersion: 1 | 2 = 2,
    /** Default signed grace period for new licenses (LICENSE_GRACE_DAYS; v2 only). */
    readonly defaultGraceDays = 0,
  ) {}

  /**
   * Public key: LICENSE_PUBLIC_KEY_PATH or the key embedded in the desktop app.
   * Private key: LICENSE_PRIVATE_KEY_PATH (optional; without it issuance is disabled, verification still works).
   * Refuses a private key that does not match the public key desktops verify against.
   */
  static load(opts: { privateKeyPath?: string; publicKeyPath?: string; formatVersion?: 1 | 2; defaultGraceDays?: number }): LicenseSigner {
    const publicKey = crypto.createPublicKey(opts.publicKeyPath ? readFileSync(opts.publicKeyPath, "utf8") : DESKTOP_LICENSE_PUBLIC_KEY_PEM);
    let privateKey: crypto.KeyObject | null = null;
    if (opts.privateKeyPath) {
      assertKeyFileSafe(opts.privateKeyPath);
      try {
        privateKey = crypto.createPrivateKey(readFileSync(opts.privateKeyPath, "utf8"));
      } catch {
        throw new Error("LICENSE_PRIVATE_KEY_PATH could not be read as a PEM private key");
      }
      const derived = crypto.createPublicKey(privateKey).export({ type: "spki", format: "der" });
      if (!derived.equals(publicKey.export({ type: "spki", format: "der" }))) {
        throw new Error("License private key does not match the license public key desktops verify against");
      }
    }
    return new LicenseSigner(privateKey, publicKey, opts.formatVersion ?? 2, opts.defaultGraceDays ?? 0);
  }

  get canSign(): boolean {
    return this.privateKey !== null;
  }

  sign(fields: SignedLicenseFields): string {
    if (!this.privateKey) throw new Error("license signing key not configured");
    return crypto.sign("RSA-SHA256", Buffer.from(canonicalize(fields)), this.privateKey).toString("base64");
  }

  verify(l: LicenseFile): boolean {
    try {
      return crypto.verify("RSA-SHA256", Buffer.from(canonicalize(l)), this.publicKey, Buffer.from(l.signature, "base64"));
    } catch {
      return false;
    }
  }
}
