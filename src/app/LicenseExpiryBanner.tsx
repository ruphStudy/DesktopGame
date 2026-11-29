import { useState } from "react";
import { useLicense } from "./LicenseContext";

// Expiry reminders at 7, 3 and 1 day(s) before expiry, and throughout a signed grace period.
// Purely informational: enforcement stays in the license service. Dismissing hides the current
// stage for this session only; the next stage (or grace) shows again.

const STAGES = [1, 3, 7] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

function dismissedKey(licenseId: string, stage: string) {
  return `license.banner.${licenseId}.${stage}`;
}

function isDismissed(key: string): boolean {
  try {
    return window.sessionStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export default function LicenseExpiryBanner() {
  const { state } = useLicense();
  const [, setTick] = useState(0);
  if (state.status !== "valid") return null;

  let stage: string | null = null;
  let text = "";
  let tone: "info" | "warn" | "bad" = "info";
  if (state.inGrace) {
    const left = state.graceEndsAt ? Math.max(0, Math.ceil((Date.parse(state.graceEndsAt) - Date.now()) / DAY_MS)) : 0;
    stage = "grace";
    tone = "bad";
    text = `License expired — grace period ends in ${left} day${left === 1 ? "" : "s"}. Renew now to avoid interruption.`;
  } else {
    const days = Math.max(0, state.daysUntilExpiry);
    const hit = STAGES.find((s) => days <= s);
    if (hit === undefined) return null;
    stage = `d${hit}`;
    tone = hit === 1 ? "bad" : hit === 3 ? "warn" : "info";
    text = days <= 1 ? "License expires within 1 day. Renew now." : `License expires in ${days} days.`;
  }
  const key = dismissedKey(state.licenseId, stage);
  if (isDismissed(key)) return null;

  const colors = { info: "#1f4fc8", warn: "#b7791f", bad: "#b0102a" }[tone];
  return (
    <div
      role="status"
      style={{
        position: "fixed", top: 8, left: "50%", transform: "translateX(-50%)", zIndex: 900, maxWidth: "92vw",
        display: "flex", alignItems: "center", gap: 10, padding: "6px 8px 6px 14px", borderRadius: 10,
        background: colors, color: "#fff", font: "600 13px system-ui, sans-serif", boxShadow: "0 4px 14px rgba(0,0,0,.45)",
      }}
    >
      <span>{text}</span>
      <button
        type="button"
        aria-label="Dismiss license reminder"
        onClick={() => {
          try {
            window.sessionStorage.setItem(key, "1");
          } catch {
            /* storage unavailable: hide for this render only */
          }
          setTick((t) => t + 1);
        }}
        style={{ border: 0, borderRadius: 6, padding: "2px 8px", background: "rgba(255,255,255,.2)", color: "#fff", font: "inherit", cursor: "pointer" }}
      >
        ×
      </button>
    </div>
  );
}
