# Sprint 9A — Operator Dashboard inside the Desktop App

Status: implemented; typechecks clean (renderer, Electron main, dashboard); dashboard rebuilt. The Electron window itself still needs a manual check.

## Approach
- **Home screen (online mode only):** an **Operator Dashboard** button calls IPC `dashboard:open`. Licensing, the home flow and the offline build are unchanged; the button doesn't render offline.
- **`electron/online/dashboardWindow.ts`:** opens a dedicated in-app window (child of the game window, no menu bar, never an external browser) on `<backend>/dashboard/?embed=desktop#/overview`.
  - Isolated session partition `persist:gz-operator-dashboard`, separate from the game renderer.
  - Sandboxed and context-isolated: no preload, no Node access.
  - Popups are denied, permission requests are denied, and navigation and redirects are pinned to `<backend>/dashboard/`.
  - DevTools are blocked in production. A short "server unreachable" page shows if the server can't be reached.
  - A single instance: pressing the button again focuses the existing window.
- **Same Sprint 8 dashboard (`server/dashboard`), no duplicated UI.** The `?embed=desktop` flag (`src/embed.ts`):
  - applies a dark neon desktop theme matching the game;
  - adds **Back to Home** (closes the window) beside Sign out;
  - shows the operator sign-in text;
  - **refuses administrator accounts** with an "Operator accounts only" screen. The admin console code is kept for Sprint 9B.
- **Server enforcement:** operator scope on every operator API (Sprint 8); every admin API is ADMIN-only.
- **Backend URL:** the same main-process setting as the terminal (Settings → game server address).

## Verification (2026-11-28, throwaway DB)
- An operator session gets **403** on `/admin/operators`, `/dashboard-users`, `/config`, `/rounds`, `/audit`, `/admin/health` and `/reports/summary`, and **200** on `/dashboard/overview`.
- `/dashboard/?embed=desktop` in the browser:
  - **Operator login:** desktop theme applied; nav limited to Overview / Machines / Players / Reports / Game rules; Back to Home and Sign out present.
  - **Admin login:** the "Operator accounts only" screen.
- Spinner, Horse Race, Lucky Card, `src/game-engine`, styles and licensing are not modified (only `Home.tsx` gets the online-only button).

## Run
Start the backend:
```bash
cd server
npm run dashboard:build
npm run dev
```
Start the desktop app in online mode (from the repository root):
```bash
VITE_GAME_MODE=online npm run dev
```
Then Home → Operator Dashboard.

## Pending
- Manual check of the Electron window (open, Back to Home, sign out).
- Carried over: Sprint 7 Online Spinner visual QA, a CSP for the Electron renderer, and Sprint 9 admin runtime checks.
- Note: the server needs Node ≥ 20; this machine's shell default is now Node 18.18 (nvm). Use Node 20+.
