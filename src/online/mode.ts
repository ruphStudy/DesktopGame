// Online/offline mode switch (see docs/sprint-01-architecture-and-isolation.md §6.1).
// Build-time only: VITE_GAME_MODE=online enables Online Spinner. Anything else,
// including unset, keeps the existing offline app unchanged.
//
// Boundary rule: Horse Race, Lucky Card and src/game-engine/** must never
// import from src/online/ or shared/.

export type GameMode = "offline" | "online";

export const GAME_MODE: GameMode = import.meta.env.VITE_GAME_MODE === "online" ? "online" : "offline";

export function isOnlineMode(): boolean {
  return GAME_MODE === "online";
}
