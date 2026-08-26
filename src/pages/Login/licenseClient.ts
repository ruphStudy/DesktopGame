import type { LicenseValidationResult, MachineIdInfo } from "../../types/license";

function hasLicenseApi(): boolean {
  return typeof window !== "undefined" && !!window.api?.license;
}

/**
 * Thin wrapper around the secure `window.api.license` bridge. Every call is
 * defensive: outside Electron (e.g. this page loaded standalone in a
 * browser during development) there's no license service to talk to, so
 * these resolve to a permissive "no gate to enforce" result rather than
 * throwing — mirroring how persistenceService.ts treats a missing
 * `window.api` as a no-op everywhere else in this app.
 */
export async function getMachineIdInfo(): Promise<MachineIdInfo | null> {
  if (!hasLicenseApi()) return null;
  try {
    return await window.api!.license.getMachineId();
  } catch (err) {
    console.error("[licenseClient] Failed to read machine ID.", err);
    return null;
  }
}

export async function getLicenseStatus(): Promise<LicenseValidationResult | null> {
  if (!hasLicenseApi()) return null;
  try {
    return await window.api!.license.getStatus();
  } catch (err) {
    console.error("[licenseClient] Failed to read license status.", err);
    return null;
  }
}

export async function selectLicenseFile(): Promise<string | null> {
  if (!hasLicenseApi()) return null;
  try {
    return await window.api!.license.selectFile();
  } catch (err) {
    console.error("[licenseClient] Failed to open file picker.", err);
    return null;
  }
}

export async function importLicenseFile(filePath: string): Promise<LicenseValidationResult | null> {
  if (!hasLicenseApi()) return null;
  try {
    return await window.api!.license.import(filePath);
  } catch (err) {
    console.error("[licenseClient] Failed to import license.", err);
    return null;
  }
}
