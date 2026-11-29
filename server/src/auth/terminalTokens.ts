import { SignJWT, jwtVerify, errors as joseErrors } from "jose";
import type { Pool } from "../db/pool.js";
import { ApiError, Errors } from "../http/errors.js";
import { licenseInvalid, machineLicenseState } from "../licensing/service.js";

export const TERMINAL_TOKEN_TTL_SECONDS = 15 * 60;
/** Clients should renew after this many seconds (2/3 of TTL). */
export const TERMINAL_TOKEN_REFRESH_AFTER_SECONDS = 10 * 60;

const ISSUER = "game-zone";
const AUDIENCE = "terminal";

export interface TerminalClaims {
  machineId: string;
  secretVersion: number;
  expiresAt: number; // epoch ms
}

export interface TerminalPrincipal {
  machineId: string;
  operatorId: string;
  name: string;
  expiresAt: number;
}

export class TerminalTokens {
  private readonly key: Uint8Array;

  /** enforceLicense (Sprint 9B): every authenticated terminal call also requires a valid machine license. */
  constructor(secret: string, private readonly enforceLicense = false) {
    this.key = new TextEncoder().encode(secret);
  }

  async sign(machineId: string, secretVersion: number): Promise<{ token: string; expiresAt: number; refreshAfter: number }> {
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ sv: secretVersion })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(machineId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + TERMINAL_TOKEN_TTL_SECONDS)
      .sign(this.key);
    return {
      token,
      expiresAt: (now + TERMINAL_TOKEN_TTL_SECONDS) * 1000,
      refreshAfter: (now + TERMINAL_TOKEN_REFRESH_AFTER_SECONDS) * 1000,
    };
  }

  async verify(token: string): Promise<TerminalClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, { issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS256"] });
      if (typeof payload.sub !== "string" || typeof payload.sv !== "number" || typeof payload.exp !== "number") {
        throw Errors.notAuthenticated();
      }
      return { machineId: payload.sub, secretVersion: payload.sv, expiresAt: payload.exp * 1000 };
    } catch (err) {
      if (err instanceof joseErrors.JWTExpired) throw new ApiError(401, "TOKEN_EXPIRED");
      if (err instanceof ApiError) throw err;
      throw Errors.notAuthenticated();
    }
  }

  /** Verifies the token AND that the machine is ACTIVE with the same credential version (revocation check). */
  async authenticate(pool: Pool, token: string, opts: { skipLicense?: boolean } = {}): Promise<TerminalPrincipal> {
    const claims = await this.verify(token);
    const { rows } = await pool.query(
      "SELECT id, operator_id, name, status, secret_version FROM machines WHERE id = $1",
      [claims.machineId],
    );
    const m = rows[0];
    if (!m || m.secret_version !== claims.secretVersion) throw Errors.notAuthenticated();
    if (m.status !== "ACTIVE") throw new ApiError(403, "TERMINAL_DISABLED");
    if (this.enforceLicense && !opts.skipLicense) {
      const lic = await machineLicenseState(pool, m.id);
      if (!lic.valid) throw licenseInvalid(lic.reason);
    }
    return { machineId: m.id, operatorId: m.operator_id, name: m.name, expiresAt: claims.expiresAt };
  }
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, value] = header.split(" ");
  return scheme?.toLowerCase() === "bearer" && value ? value : null;
}
