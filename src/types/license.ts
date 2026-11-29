// Renderer-side mirror of the IPC contract in electron/license/licenseService.ts.
// The renderer never sees raw device info or the signing/verification
// internals — only these already-validated, serializable shapes.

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
  validFrom?: string;
  graceDays?: number;
  inGrace?: boolean;
  graceEndsAt?: string;
  boundTo?: "STABLE" | "LEGACY";
}

export type LicenseValidationResult =
  | { valid: true; license: LicenseDetails }
  | { valid: false; error: LicenseErrorCode; license?: LicenseDetails };

export interface MachineIdInfo {
  machineId: string;
  display: string;
  /** False when the stable machine identifier could not be read (no fallback ID is used). */
  available?: boolean;
}

const ERROR_MESSAGES: Record<LicenseErrorCode, string> = {
  NO_LICENSE: "No license found. Import a license file to activate.",
  UNREADABLE_FILE: "Couldn't read that file. Choose a valid license file.",
  MALFORMED: "This license file is malformed or incomplete.",
  INVALID_SIGNATURE: "This license's signature is invalid.",
  WRONG_MACHINE: "This license is bound to a different machine.",
  EXPIRED: "This license has expired. Import a renewed license to continue.",
  NOT_YET_VALID: "This license is not active yet. Check its start date or the system date/time.",
  MACHINE_ID_UNAVAILABLE:
    "This computer's machine ID could not be read, so the license can't be checked. Contact support.",
  CLOCK_ROLLBACK:
    "System date/time change detected. Please correct the system date/time or import a renewed license.",
};

export function describeLicenseError(code: LicenseErrorCode): string {
  return ERROR_MESSAGES[code];
}
