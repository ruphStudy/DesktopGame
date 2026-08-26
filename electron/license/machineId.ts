import os from "os";
import crypto from "crypto";

function getPrimaryMacAddress(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    const addrs = interfaces[name] || [];
    for (const addr of addrs) {
      if (!addr.internal && addr.mac && addr.mac !== "00:00:00:00:00:00") {
        return addr.mac;
      }
    }
  }
  return "";
}

/** Raw device characteristics used only to derive the hash below — never
 * stored or exposed on their own. */
function collectRawFingerprint(): string {
  const cpuModel = os.cpus()?.[0]?.model ?? "";
  return [os.hostname(), os.platform(), os.arch(), cpuModel, getPrimaryMacAddress()].join("|");
}

/**
 * Single shared normalization used everywhere a machine ID is generated,
 * displayed, or compared: trims whitespace, uppercases, and strips
 * hyphens. Without this, a license whose machineId was copy-pasted from
 * the activation screen's *hyphenated display* form (e.g. "C083-33C3-B72B")
 * would never raw-equal the canonical un-hyphenated ID `getMachineId()`
 * returns ("C08333C3B72B") — even on the exact right machine.
 *
 * normalizeMachineId(" c083-33c3-b72b ") -> "C08333C3B72B"
 */
export function normalizeMachineId(value: string): string {
  return value.trim().toUpperCase().replace(/-/g, "");
}

/**
 * Deterministic, machine-tied identifier: stable across normal app restarts
 * (derived from hostname/platform/arch/CPU model/primary MAC, not a random
 * value), and reasonably specific to this physical machine. Only the
 * derived hash — never the raw device details — is stored or exposed to
 * the renderer. Truncated to 12 hex chars (48 bits) purely so it stays
 * short enough for a person to read/copy/type; this is a device-binding
 * key, not a cryptographic secret (the signature is what actually secures
 * the license).
 */
export function getMachineId(): string {
  const raw = collectRawFingerprint();
  const hash = crypto.createHash("sha256").update(raw).digest("hex").toUpperCase().slice(0, 12);
  return normalizeMachineId(hash);
}

/** Human-friendly grouped form, e.g. "A92F-71CD-82AB". */
export function formatMachineIdDisplay(machineId: string): string {
  const normalized = normalizeMachineId(machineId);
  return normalized.match(/.{1,4}/g)?.join("-") ?? normalized;
}
