import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getLicenseStatus } from "../pages/Login/licenseClient";
import type { LicenseErrorCode } from "../types/license";
import type { GameType } from "../game-engine/types/gameTypes";

const EXPIRY_WARNING_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type LicenseState =
  | { status: "checking" }
  // No license service to talk to (e.g. loaded standalone in a browser,
  // outside Electron) — treated as unrestricted, same fallback used
  // throughout this app wherever window.api is unavailable.
  | { status: "unavailable" }
  | {
      status: "valid";
      licenseId: string;
      customerId: string;
      plan: string;
      expiresAt: string;
      games: GameType[];
      daysUntilExpiry: number;
      /** Past expiry but inside the signed grace period. */
      inGrace: boolean;
      graceEndsAt?: string;
    }
  | {
      status: "invalid";
      error: LicenseErrorCode;
      license?: { licenseId: string; customerId: string; plan: string; games: string[]; expiresAt: string };
    };

interface LicenseContextValue {
  state: LicenseState;
  /** Single shared access check reused by the game-route guard and the
   * Home dashboard — never re-implemented per page. */
  canAccessGame: (gameType: GameType) => boolean;
  refresh: () => Promise<void>;
}

const LicenseContext = createContext<LicenseContextValue | null>(null);

function toState(result: Awaited<ReturnType<typeof getLicenseStatus>>): LicenseState {
  if (result === null) return { status: "unavailable" };

  if (result.valid) {
    const daysUntilExpiry = Math.ceil((Date.parse(result.license.expiresAt) - Date.now()) / DAY_MS);
    return {
      status: "valid",
      licenseId: result.license.licenseId,
      customerId: result.license.customerId,
      plan: result.license.plan,
      expiresAt: result.license.expiresAt,
      games: result.license.games as GameType[],
      daysUntilExpiry,
      inGrace: result.license.inGrace === true,
      graceEndsAt: result.license.graceEndsAt,
    };
  }

  return { status: "invalid", error: result.error, license: result.license };
}

export function LicenseProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LicenseState>({ status: "checking" });

  const refresh = useCallback(async () => {
    const result = await getLicenseStatus();
    setState(toState(result));
  }, []);

  useEffect(() => {
    void refresh();
    // Re-check hourly (expiry/grace boundaries while the app stays open) and whenever the main
    // process installs a renewed license or corrects the trusted clock.
    const timer = window.setInterval(() => void refresh(), 60 * 60 * 1000);
    const off = window.api?.license?.onChanged?.(() => void refresh());
    return () => {
      window.clearInterval(timer);
      off?.();
    };
  }, [refresh]);

  const canAccessGame = useCallback(
    (gameType: GameType) => {
      if (state.status === "unavailable") return true;
      if (state.status !== "valid") return false;
      return state.games.includes(gameType);
    },
    [state],
  );

  const value = useMemo(() => ({ state, canAccessGame, refresh }), [state, canAccessGame, refresh]);

  return <LicenseContext.Provider value={value}>{children}</LicenseContext.Provider>;
}

export function useLicense(): LicenseContextValue {
  const ctx = useContext(LicenseContext);
  if (!ctx) throw new Error("useLicense must be used within a LicenseProvider");
  return ctx;
}

export { EXPIRY_WARNING_DAYS };
