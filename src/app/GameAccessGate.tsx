import { Navigate, Outlet } from "react-router-dom";
import { useLicense } from "./LicenseContext";
import type { GameType } from "../game-engine/types/gameTypes";

interface GameAccessGateProps {
  gameType: GameType;
}

/** Per-game route guard, nested inside LicenseGate: blocks direct
 * navigation to a game route that isn't included in the active license's
 * `games` list, redirecting to Home instead of relying on the dashboard
 * cards alone to enforce access. Reuses the same shared `canAccessGame`
 * helper the Home cards use — no separate access-check logic. */
function GameAccessGate({ gameType }: GameAccessGateProps) {
  const { state, canAccessGame } = useLicense();

  if (state.status === "checking") return null;
  if (!canAccessGame(gameType)) return <Navigate to="/home" replace />;
  return <Outlet />;
}

export default GameAccessGate;
