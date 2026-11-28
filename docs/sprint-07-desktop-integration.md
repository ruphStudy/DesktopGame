# Sprint 7 — Existing Desktop Spinner Integration

Branch `onlinegame`. The desktop app stays Electron. Online mode is opt-in at build time (`VITE_GAME_MODE=online`); the default build is the unchanged offline app.

## What was added

| Layer | File | Role |
|---|---|---|
| Main process | `electron/online/terminal.ts` | Backend URL, activation with the license machine ID, secret encrypted with `safeStorage`, 15 min token cache and renewal, whitelisted backend calls |
| Main process | `electron/main.ts` (additive) | `terminal:*` IPC handlers; generic `db:get/setSetting` refuse `online.terminal.*` and `online.backendUrl` |
| Preload | `electron/preload.ts` (additive) | `window.api.terminal` (status, setBackendUrl, activate, getToken, deactivate, request) |
| Renderer | `src/online/controller.ts` | Framework-free client: Socket.IO `/terminal`, clock sync, snapshot resync, bids, recovery, rules, session |
| Renderer | `src/online/useOnlineSpinner.ts` | React binding (`useSyncExternalStore`), sessionStorage for the player session |
| Renderer | `src/pages/Spinner/online/OnlineSpinner.tsx` | Online screen reusing `SpinnerWheel`, `PlayerEntriesPanel`, `TimerDisplay`, `WinningNumberPanel`, sounds, background, decor and classes |
| Renderer | `src/pages/Settings/OnlineSettings.tsx` | Server address, activation, sound, published rules (read-only) |
| Renderer | `src/online/online.css` | `online-*` classes only |
| Routing | `src/app/router.tsx` | Online mode swaps only `/games/spinner` and `/settings` (lazy-loaded) |
| Types/config | `src/types/electronApi.d.ts`, `tsconfig.json` (+`shared/protocol`), `package.json` (+`socket.io-client`), `.env.example` | — |

## Online behaviour

- **Activation:** the screen shows the license machine ID and server address and takes the activation code. Main activates and stores the secret encrypted. The renderer only ever gets access tokens; IPC calls are whitelisted, with no generic proxy.
- **Tokens:** main caches the token until `refreshAfter` (10 min) and renews from the secret. Every socket (re)connect asks main for a token, and the controller sends `auth:refresh` before expiry. A `terminal:disabled` push forces a server re-check, so revoked credentials are wiped and the activation screen returns.
- **Player:** code + PIN login through main (no CORS, no secret). Balance always comes from the server (acks, `wallet:balance`, `round:settled`); there is no local wallet. Logout; session recovery after reconnect or window reload; `session:ended` returns to login.
- **Rules first:** the published rules (title, full text, version) open automatically and bidding stays disabled until "I have read the rules" is pressed for that rule version. In strategy mode a permanent banner reads *"Strategy game: results depend on all players' bids — not random"*, and the rules modal repeats it with "no payout percentage is guaranteed". Server settings (numbers, 9×, bidding time, limits, versions) are shown read-only.
- **Round and countdown:** state from `state:sync` and `round:state`; countdown to `locksAt` on the server clock (5-ping offset, re-synced every 30 s). Bidding is disabled at the deadline, outside OPEN, while disconnected, without a player, or before the rules are accepted.
- **Bids:**
  - The same 10 inputs: Enter places one, **Place Bids** places all.
  - The entries panel shows only server-confirmed bids. Its remove and clear buttons map to `bet:cancel` and `bet:clear`.
  - The manual SPIN and New Round controls are not present online.
- **Wheel:** animates only the server's number. It starts at `spinStartAt` and finishes at `spinStartAt + spinDurationMs` (duration = remaining time). With under 1 s left (late join or reconnect) it lands directly on the number. Wins, celebration and the balance come from `round:settled`.
- **Connectivity:** a status bar (Connected / Connecting / Disconnected / Opened elsewhere) and a blocking overlay while disconnected. Socket.IO auto-reconnects (1–10 s), and server-initiated disconnects are reconnected explicitly. After reconnect: clock sync → player re-attach → snapshot → `bet:status` for unconfirmed requests. Confirmed requests are kept; rejected ones are shown; unknown ones are resent with the same `requestId` **only if their round is still open**, otherwise dropped with a "round closed" notice.
- **History and verification:** last results from the server. **Verify last round** shows commitment ✓, independent recomputation ✓, tie set and seed.
- **Settings:** sound uses `online.spinner.soundEnabled`. Offline `spinner.*` keys and `Settings.tsx` are untouched. Changing the server address wipes activation, so credentials are only sent to the server that issued them.

## Offline protection

- Not modified: `Spinner.tsx`, `HorseRace`, `LuckyCard`, `Settings.tsx`, `src/game-engine/**`, `global.css` (diff empty).
- Default build is offline. The online screens are separate lazy chunks that offline builds never load; online CSS is in its own chunk. The offline main bundle contains no `socket.io` code.
- Main-process changes are additive. Existing IPC channels behave the same except that the reserved online keys can't be read or written through the generic settings channel.

## Checklist

- [x] 7.1 Isolated OnlineSpinner, reused components and layout, mode switch (default offline)
- [x] 7.2 Activation with license machine ID, encrypted credentials in main, token renewal, secret never in renderer
- [x] 7.3 Player login/logout/recovery, server balance, expired sessions, revoked terminals
- [x] 7.4 Socket namespace, server-clock countdown, place/cancel/clear, deadline lock, no manual spin/new round
- [x] 7.5 Server-number animation with server timing, late join/mid-spin, authoritative wins
- [x] 7.6 Connection states, bidding blocked offline, snapshot restore, `bet:status` before retry, no expired-round resubmits
- [x] 7.7 Read-only settings, rules before participation, strategy disclosure, rule version, verification, server history, sound preference, isolated keys
- [x] 7.8 Essential verification and docs
- [ ] Visual check in the Electron window (manual, below)
- [ ] Commit (by user)

## Verification (2026-11-28)

- Typecheck: renderer `tsconfig.json` and `electron/tsconfig.json` clean. Vite builds pass in offline and online modes; online code is in lazy chunks only.
- 36/36 headless checks. They drove the real `controller.ts` and the real `electron/online/terminal.ts` (Electron safeStorage, DB and machine-ID stubbed) against a live backend: throwaway DB, 30 s rounds, strategy mode, two terminals. Covered:
  - Activation screen; bad code rejected; activation with the license ID; connected.
  - Secret encrypted and absent from renderer state and IPC results; token cached (15 min); IPC whitelist.
  - Rules loaded with strategy disclosure and no odds claim; read-only 9× / 1–10.
  - Wrong PIN rejected; login with server balance; bidding gated by rules; clock offset.
  - Place, cancel and clear with balances.
  - Transport drop blocks bidding and auto-reconnects. Snapshot restores bets and balance; an unknown current-round request is resent once; an expired-round request is dropped.
  - Second terminal on the same round and deadline; bidding disabled after the deadline; identical number and spin timing on both; settlement at spin end; authoritative 9× and balance matching the server wallet; bets marked WON/LOST; snapshot rebuilds the spin; verification via IPC; history.
  - Session recovery in a new screen; logout.
  - Revocation → activation required with credentials wiped. Changing the server address wipes credentials.
- **Not verified:** the rendered UI (layout, animation smoothness, overlays). No display automation was available; use the manual steps below.

## Manual testing

1. Backend:
   ```bash
   cd server && npm run dev
   ```
2. Create test data. As admin, use REST (see `server/README.md`): log in, create an operator, `POST /machines` with this PC's machine ID (shown on the activation screen), `POST /machines/:id/activation-code`, `POST /players`, `POST /players/:id/grants`.
3. Desktop in online mode:
   ```bash
   VITE_GAME_MODE=online npm run dev
   ```
   Open Spin Wheel → activate → read and accept rules → player login → bid → watch the countdown, lock, spin and settlement.
4. Reconnection: stop and restart the backend mid-round; the overlay shows and the state restores.
5. Revocation: `POST /machines/:id/revoke`; the app returns to the activation screen.
6. Offline protection:
   ```bash
   npm run dev
   ```
   Spinner, Horse Race, Lucky Card and Settings behave as before.
