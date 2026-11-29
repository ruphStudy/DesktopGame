import os from "os";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execFileSync } from "child_process";

// Machine identity.
//
// v2 (current): derived from the operating system's install identifier, which does not change
// with reboots, network adapters (Wi-Fi/LAN/VPN/WSL), or PC renames:
//   Windows  HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid
//   macOS    IOPlatformUUID (ioreg)
//   Linux    /etc/machine-id (or /var/lib/dbus/machine-id)
// It changes only on an OS reinstall or a cloned/sysprepped disk; those cases need an admin
// "Rebind machine". If the identifier cannot be read, there is NO fallback: the ID is reported
// as unavailable so licenses fail closed instead of binding to an unstable value.
//
// v1 (legacy): hostname/platform/arch/CPU/first-MAC fingerprint. Kept only so licenses issued
// to it keep working while that fingerprint still matches; never used for new licenses.

const V2_NAMESPACE = "gamezone.machine-id.v2";

/**
 * Single shared normalization used everywhere a machine ID is generated, displayed, or compared:
 * trims whitespace, uppercases, and strips hyphens.
 * normalizeMachineId(" c083-33c3-b72b ") -> "C08333C3B72B"
 */
export function normalizeMachineId(value: string): string {
  return value.trim().toUpperCase().replace(/-/g, "");
}

const shortHash = (input: string) => normalizeMachineId(crypto.createHash("sha256").update(input).digest("hex").toUpperCase().slice(0, 12));

// ---------- v2: OS install identifier ----------

function readWindowsMachineGuid(): string | null {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const reg = path.join(root, "System32", "reg.exe");
  // /reg:64 avoids WOW64 redirection so 32- and 64-bit builds read the same value.
  const out = execFileSync(reg, ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 5000,
  });
  const m = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{36})/.exec(out);
  return m ? m[1] : null;
}

function readMacPlatformUuid(): string | null {
  const out = execFileSync("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8", timeout: 5000 });
  const m = /"IOPlatformUUID"\s*=\s*"([0-9A-Fa-f-]{36})"/.exec(out);
  return m ? m[1] : null;
}

function readLinuxMachineId(): string | null {
  for (const p of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    try {
      const v = fs.readFileSync(p, "utf8").trim();
      if (/^[0-9a-f]{32}$/i.test(v)) return v;
    } catch {
      /* try next */
    }
  }
  return null;
}

/** Rejects empty, all-zero and all-F placeholders some images ship with. */
function plausible(id: string | null): id is string {
  if (!id) return false;
  const hex = id.replace(/-/g, "").toLowerCase();
  return hex.length >= 32 && !/^0+$/.test(hex) && !/^f+$/.test(hex);
}

function readPlatformIdentifier(): string | null {
  try {
    const id = process.platform === "win32" ? readWindowsMachineGuid() : process.platform === "darwin" ? readMacPlatformUuid() : readLinuxMachineId();
    return plausible(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

let v2Cache: string | null | undefined;

/** Stable machine ID (v2), or null when the OS identifier cannot be read. Cached per process. */
export function getStableMachineId(): string | null {
  if (v2Cache === undefined) {
    const raw = readPlatformIdentifier();
    v2Cache = raw ? shortHash(`${V2_NAMESPACE}|${process.platform}|${raw}`) : null;
    if (!v2Cache) console.error("[license] Stable machine identifier unavailable on this system (no fallback is used).");
  }
  return v2Cache;
}

// ---------- v1: legacy fingerprint (compatibility only) ----------

function getPrimaryMacAddress(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const addr of interfaces[name] || []) {
      if (!addr.internal && addr.mac && addr.mac !== "00:00:00:00:00:00") return addr.mac;
    }
  }
  return "";
}

/** Legacy v1 fingerprint, recomputed live (never stored). Only used to keep old licenses working. */
export function getLegacyMachineId(): string {
  const cpuModel = os.cpus()?.[0]?.model ?? "";
  return shortHash([os.hostname(), os.platform(), os.arch(), cpuModel, getPrimaryMacAddress()].join("|"));
}

// ---------- public API ----------

/**
 * The machine ID shown for activation and used for all new licenses (v2). Empty string when the
 * stable identifier is unavailable — callers must treat that as an error, never as a match.
 */
export function getMachineId(): string {
  return getStableMachineId() ?? "";
}

/** IDs this machine can currently prove: stable v2 plus the live legacy fingerprint. */
export function getAcceptedMachineIds(): { stable: string | null; legacy: string } {
  return { stable: getStableMachineId(), legacy: getLegacyMachineId() };
}

/** Human-friendly grouped form, e.g. "A92F-71CD-82AB". */
export function formatMachineIdDisplay(machineId: string): string {
  const normalized = normalizeMachineId(machineId);
  return normalized.match(/.{1,4}/g)?.join("-") ?? normalized;
}
