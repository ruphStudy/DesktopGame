# Sprint 1 — Architecture Audit & Game Isolation Plan

Status: **Sprint 1 complete.** Planning plus an inert online skeleton (section 8). No existing game code changed.
Branch: `onlinegame`. Online migration scope: **Spinner only**. Horse Race and Lucky Card stay offline and unchanged.

## 1. Confirmed requirements (final)

- Existing Electron desktop app connected to a central online backend. No browser game.
- One shared, server-controlled round and one common winning number across all machines.
- Numbers 1–10, fixed **9×** winning multiplier. Virtual points only.
- Machine-wise payout target **70%** (retention 30%). Preferred band 65–75%, acceptable band 60–80%. Targets, not guarantees.
- Warm-up phase, cumulative machine-wise accounting, carry-forward across days and months.
- All-machine payout analysis.
- **Explicitly disclosed bid-dependent result rules.** The wheel is not advertised as random.
- Machine operator dashboard (daily/weekly/monthly) and central admin dashboard (all machines).
- Automated 30-day multi-machine simulation, multiple seeds, isolated test data, 2–3 h budget.
- Stack: Node.js, TypeScript, Fastify, Socket.IO, PostgreSQL. Local-first; cloud later.

## 2. Current state (audit summary)

| Area | Today |
|---|---|
| Shell | Electron 43 (`electron/main.ts`), contextIsolation + sandbox, single-instance, DevTools blocked in prod |
| UI | React 18 + TS + Vite 5, HashRouter (`src/app/router.tsx`) |
| Games | `src/pages/Spinner`, `src/pages/HorseRace`, `src/pages/LuckyCard` |
| Shared engine | `src/game-engine/` — types, config, constants, `roundService`, `persistenceService`, `gameUtils`, `useCountdown` |
| Storage | `node:sqlite` → `userData/game-zone.db`: `round_history` (summaries), `settings` (k/v) |
| Bridge | `preload.ts` → `window.api.history / settings / license` |
| License | Offline signed file, machine-bound (`electron/license/`) |
| Build | `npm run dev` (Vite :5173 + Electron), `build`, `build:win` (NSIS) |
| Network | None. No backend, no HTTP/WebSocket client, no CSP |

Spinner already has 10 segments (`wheelGeometry.SEGMENT_COUNT = 10`).

Spinner authority that moves to the server:
- Winning number: `src/pages/Spinner/random.ts`
- Round timer/phase: `Spinner.tsx` (`roundEndsAtRef`, interval tick)
- Payout math: `gameUtils.calculateWinners`, `calculateTotalPoints`
- History: `persistenceService` → local SQLite
- Round seconds / multiplier: `gameConfig` → local `settings`

## 3. Game isolation principles (final strategy: section 6)

Rule: **the online path is additive.** No file used by Horse Race / Lucky Card is edited.

| Shared file | Used by | Plan |
|---|---|---|
| `game-engine/services/roundService.ts` | All 3 | Not edited. Online Spinner may reuse it for client-side input validation only |
| `game-engine/services/persistenceService.ts` | All 3 | Not edited. Online Spinner gets history from server |
| `game-engine/config/gameConfig.ts` | All 3 | Not edited. Round seconds and multiplier come from server; sound stays local |
| `game-engine/utils/gameUtils.ts` | All 3 | Not edited. Payout math lives on server |
| `game-engine/constants/gameDefaults.ts` | All 3 | Not edited. Spinner's 9× comes from server config |
| `game-engine/hooks/useCountdown.ts` | Horse, Lucky | Not touched |
| `components/*`, `styles/global.css` | All | Not touched |
| `electron/database.ts`, `preload.ts` | All | Additive only; existing channels unchanged |
| `electron/main.ts` | All | One addition: CSP with `connect-src` limited to the configured backend URL |

New code locations:
- `server/` — Fastify + Socket.IO + PostgreSQL; own `package.json`; excluded from Electron `build.files`
- `shared/protocol/` — TS event/payload types used by `server/` and `src/online/`
- `src/online/` — connection service, server clock sync, connection-state hook, backend URL config
- `src/pages/Spinner/` — server-driven; keeps `SpinnerWheel`, `wheelGeometry.calculateSpinTargetRotation`, sounds, panels, layout

Regression guard: Horse Race and Lucky Card build and behave identically; their release-checklist items are unchanged.

## 4. Target architecture

> **Final (Sprint 11):** one Fastify backend (Node 22 LTS) + one PostgreSQL database + one web admin portal (`/dashboard/`) + one Electron app (embedded operator dashboard), behind a TLS reverse proxy. Deployment, security, backup and packaging: `docs/production-deployment.md`; QA: `docs/qa-checklist.md`.

### 4.1 Round lifecycle (one global round)
`OPEN` (bets, countdown) → `LOCKED` (bets closed) → `RESOLVING` (server picks result) → `SPINNING` (broadcast `winningNumber`, `spinStartAt`, `spinDurationMs`) → `SETTLED` (payouts, ledger) → next `OPEN`.
Clients never generate results; they animate to the server number using a server-time offset. Disconnected terminals show an overlay, betting is disabled, and state resyncs on reconnect.

### 4.2 Result selection (bid-dependent, disclosed)

> **Status (Sprint 6 revision):** implemented as engine **`TARGET_BALANCED_V1`** (default, approved strategy mode, `server/src/engine/result.ts`), with an exact published cost formula, commit-reveal tie-breaking and public verification. `UNIFORM_RANDOM_V1` stays as a separate supported mode. Exact specification and remaining differences: `docs/sprint-06-result-settlement.md`.
Runs once per round in `RESOLVING`, after bets are locked.
1. For each candidate number `n` in 1–10, compute each machine's projected payout ratio after this round:
   `ratio_m(n) = (cumWon_m + 9 × bet_m[n]) / (cumBet_m + roundBet_m)`
2. Cost per machine: 0 inside the preferred band (65–75%); rising penalty between preferred and acceptable bands; steep penalty outside 60–80%. Weight by machine `cumBet_m` so larger machines are not dominated by tiny ones.
3. Total cost(n) = Σ machine costs, plus a small term pulling the all-machine ratio toward 70%.
4. Pick the minimum-cost `n`. Ties and candidates within a tolerance of the minimum are chosen by a seeded RNG (seed logged per round).
5. Machines with no bets in the round are unaffected; a round with no bets anywhere uses the seeded RNG.
Every round stores the inputs (per-number bet totals, per-machine ratios), the candidate costs and the seed, so results can be audited and replayed.

### 4.3 Warm-up
A machine is in warm-up until it has **`warmup.rounds` settled rounds with bets** (default 300; configurable per config version and per simulation run, with `warmup.weight` default 0.5). During warm-up its cost uses only the acceptable band (60–80%), with lower weight, so early variance is not over-corrected. After warm-up the full cost in 4.2 applies.

### 4.4 Accounting and carry-forward
- `machine_ledger`: one row per machine per round (bet, won, net, ratio-after). Append-only.
- Cumulative totals per machine never reset. Days and months are reporting views; balances carry forward across them automatically.
- Accounting day boundary: 00:00 in a configured timezone (`ACCOUNTING_TZ`, set per deployment).
- Daily snapshot table `machine_daily_totals` (opening cumulative, day bet/won/net, closing cumulative). Weekly/monthly reports aggregate daily rows.

### 4.5 Published result rules
`result_rules` (versioned): plain-language explanation of 4.2–4.4, active config values, and effective date. It is shown in the terminal (Spinner rules panel) and on both dashboards. The rule version is stored on each round.

### 4.6 Terminal identity

> **Sprint 9B (unified licensing):** the separate GameLicence service (Express + MongoDB + Razorpay) is folded into this backend. Licenses live in PostgreSQL (`licenses`, migration 005), are issued, renewed, revoked and downloaded from the admin portal, and are enforced on every terminal request (machine binding, operator, expiry, revocation). The installed license also handles first-time terminal activation. The `.license` format and signature are unchanged. Final shape: one Fastify backend, one PostgreSQL database, one admin web portal, one Electron app with the embedded Operator Dashboard. See `docs/sprint-09b-license-integration.md`.

The online layer sits on top of the existing offline license. The license gate stays as is. Each machine is registered on the server by its existing machine ID and gets a server-issued terminal key, used for Socket.IO auth.

### 4.7 Server-owned config (`payout_config`, versioned)
Multiplier 9, target 70%, bands 65–75 / 60–80, warm-up 300 rounds (configurable), **round 900 s (configurable)**, spin 6.5–7.5 s, lock window 5 s before spin. Defaults in `server/src/config/defaults.ts`.

### 4.8 Data model (PostgreSQL)
`machines`, `operators`, `operator_machines`, `rounds`, `bets`, `round_results` (incl. candidate costs and seed), `machine_ledger`, `machine_daily_totals`, `payout_config`, `result_rules`, `admin_users`, `audit_log`.

### 4.9 Dashboards

> **Sprint 9A:** operators open the same web dashboard inside the desktop app (Home → Operator Dashboard): an isolated, sandboxed in-app window on `<backend>/dashboard/?embed=desktop`, operator accounts only. See `docs/sprint-09a-operator-dashboard-desktop.md`.
- Operator: own machines; daily/weekly/monthly bet, won, net, payout %, retention %, band status, carry-forward.
- Admin: all machines, all-machine payout analysis, band distribution, config and rule versions, machine registration.
- Served by Fastify as a separate web admin surface (not the game; the game stays in Electron).

### 4.10 Simulation

> **Sprint 10:** implemented as `server/src/sim/` + `npm run sim:*`. Instead of a pure engine loop, it runs the **production** bid service, result engine and settlement against an isolated simulation database with a simulated clock (account days follow simulated time). Isolation is a separate guarded database (not per-run schemas). See `docs/sprint-10-simulation.md`.
- Result engine is a pure module (`server/src/engine/`) with no I/O, so it runs headless at accelerated time.
- Runner: 30 simulated days × N machines (default 20) × multiple seeds (default 5), synthetic bet profiles per machine.
- Isolated data: each run writes to its own schema `sim_<runId>`, never the live schema.
- Budget: batched inserts and in-memory cumulative state keep a full run inside 2–3 h. Output: per-machine and all-machine payout curves, band hit rates, warm-up convergence.

## 5. Spinner detailed audit (Prompt 1.2)

| Item | Finding | Files |
|---|---|---|
| Entry / UI | Route `/games/spinner` → `Spinner.tsx` (all state + logic in one component). UI parts: `SpinnerWheel`, `PlayerEntriesPanel`, `TimerDisplay`, `WinningNumberPanel`, `HistoryPanel`, `RoundSummary`, `NumberSelector`; bid row (10 inputs) inline in `Spinner.tsx` | `src/pages/Spinner/*` |
| Round lifecycle | Local `OPEN` → `LOCKED` only. Deadline countdown (`roundEndsAtRef`, 1 s tick). At 0: auto-spin if entries exist, else timer restarts; auto-spin off leaves 00:00. Manual **SPIN** button and manual **New Round** button | `Spinner.tsx` |
| Bids | Per-number inputs, Enter adds one, **Add Entry** adds all. Rule: points finite and ≥ 1, floored; blank name → `Player N`. Remove/clear only while OPEN. IDs from `Date.now()+Math.random` | `Spinner.tsx`, `game-engine/services/roundService.ts`, `utils/gameUtils.ts` |
| Winning number | `generateWinningNumber()` (crypto, uniform) chosen before animation; spin 6.5–7.5 s random; `calculateSpinTargetRotation` maps number → angle | `random.ts`, `wheelGeometry.ts` |
| Wallet / settlement | **No wallet exists.** Points are not debited; winnings (`points × multiplier`) are display-only. No balances, no ledger | `gameUtils.calculateWinners` |
| Spin end | `onTransitionEnd` (transform) + fallback timeout → `finishSpin` computes winners, sounds, celebration, history | `SpinnerWheel.tsx`, `Spinner.tsx` |
| Local DB | `round_history` (summary per round), `settings` keys `spinner.*` (round seconds, multiplier, sound, auto-spin). History clear button deletes local rows | `persistenceService.ts`, `gameConfig.ts`, `electron/database.ts` |
| Settings page | Edits Spinner round duration and multiplier (`spinner` prefix) | `src/pages/Settings/Settings.tsx` |
| Reusable as-is | `SpinnerWheel`, `wheelGeometry`, `sound.ts`, `TimerDisplay`, `WinningNumberPanel`, `PlayerEntriesPanel`, `HistoryPanel`, `NeonButton/NeonPanel/GlowText`, backgrounds and CSS | — |
| Moves to backend | Round clock and phases, bet acceptance/validation and IDs, winning-number selection, spin duration, payout calc, wallet debit/credit, ledger, history, multiplier and round config | — |
| Shared with Horse/Lucky | `roundService`, `gameUtils`, `persistenceService`, `gameConfig`, `gameDefaults`, `gameTypes`, components, `global.css` (Spinner uses `horse-race-big-winner` classes) | `src/game-engine/*`, `src/styles/global.css` |

Migration risks:
1. **No wallet:** a machine points balance, debit at bet time and credit at settlement must be designed from scratch (server ledger is the only source).
2. **Default multiplier is 5** in shared `gameDefaults.ts`; 9× must come from server config without editing the shared constant.
3. **Default round is 600 s** (shared constant); server sets the live value.
4. **Manual SPIN / New Round / auto-spin / Clear History** conflict with a shared server round; online Spinner must hide or disable them.
5. **Settings page** writes Spinner multiplier and duration locally; online these become read-only (server-owned).
6. **Single large component:** `Spinner.tsx` mixes UI and logic; the online refactor must swap logic without touching markup and animations.
7. **Animation sync:** wheel end depends on CSS `transitionend`; late joiners or reconnects mid-spin need a rotation computed from `spinStartAt` and server time.
8. **Client IDs and time:** `Date.now()` IDs and timestamps must be replaced by server-issued values.
9. **Shared CSS class** (`horse-race-big-winner`) must not be renamed or edited.
10. **Bets placed while offline:** must be rejected (no local queue) to keep the server ledger authoritative.

## 6. Online Spinner isolation strategy (Prompt 1.3)

### 6.1 Approach
- The offline `src/pages/Spinner/Spinner.tsx` stays **byte-for-byte unchanged**.
- A new `src/pages/Spinner/online/OnlineSpinner.tsx` renders the same layout and classes, composed from the existing Spinner sub-components, with all logic driven by server events.
- Mode switch: build-time `VITE_GAME_MODE=offline|online` (default `offline`). Read once in a new `src/online/mode.ts`.
- `router.tsx` gets one additive change: `/games/spinner` renders `OnlineSpinner` when online, `Spinner` otherwise; `/settings` renders `OnlineSettings` when online. Horse Race and Lucky Card routes are untouched in both modes.

### 6.2 Shared dependency map

| Dependency | Spinner | Horse | Lucky | Online Spinner use |
|---|---|---|---|---|
| `game-engine/types/gameTypes.ts` (`GameType`, `RoundStatus`, `GameWinner`, `GameRoundHistory`) | ✓ | ✓ | ✓ | Read-only import. Online phases are **not** added to `RoundStatus`; they live in `shared/protocol` and map to `OPEN`/`LOCKED` for sub-components |
| `game-engine/services/roundService.ts` | ✓ | ✓ | ✓ | Not used for authority. Client pre-check only (points ≥ 1) |
| `game-engine/utils/gameUtils.ts` | ✓ | ✓ | ✓ | Not used. Payouts come from server |
| `game-engine/services/persistenceService.ts` | ✓ | ✓ | ✓ | Only `loadSetting`/`saveSetting` for key `online.spinner.soundEnabled` |
| `game-engine/config/gameConfig.ts` (prefixes `spinner`, `horseRacing`, `luckyCard`) | ✓ | ✓ | ✓ | Not used. `spinner.*` keys are left as they are for offline mode |
| `game-engine/constants/gameDefaults.ts` (multiplier 5, round 600 s) | ✓ | ✓ | ✓ | Not used. Values come from server config |
| `game-engine/hooks/useCountdown.ts` | — | ✓ | ✓ | Not used. Online countdown is computed from server `endsAt` + clock offset |
| `components/*` (`NeonButton`, `NeonPanel`, `GlowText`, `GameCard`, `GamePageLayout`) | ✓ | ✓ | ✓ | Reused unchanged |
| `styles/global.css` (incl. `horse-race-big-winner`) | ✓ | ✓ | ✓ | Reused unchanged; no edits, no renames |
| `electron/database.ts` tables `round_history`, `settings` | ✓ | ✓ | ✓ | `round_history` not used online; `settings` used only for `online.*` keys |
| `electron/preload.ts`, `main.ts` | ✓ | ✓ | ✓ | Additive: `terminal.activate` / `terminal.getToken` / `terminal.getStatus` IPC (see 7.2); CSP `connect-src` for backend URL in online mode only |
| License gate, `GameAccessGate`, `LicenseContext` | ✓ | ✓ | ✓ | Unchanged; still required before any game |

### 6.3 Reuse vs. new

Reused unchanged: `SpinnerWheel`, `wheelGeometry`, `sound.ts`, `TimerDisplay`, `WinningNumberPanel`, `PlayerEntriesPanel`, `HistoryPanel`, `RoundSummary`, `NumberSelector`, background asset, all components and CSS.

New, online-only (planned paths):

| Concern | Client | Server |
|---|---|---|
| Mode & config | `src/online/mode.ts`, `src/online/config.ts` (`VITE_BACKEND_URL`, default `http://localhost:4000`) | `server/src/config/` (versioned `payout_config`) |
| Networking | `src/online/socket.ts` (Socket.IO client, auth with terminal key), `src/online/clock.ts` (server offset), `useOnlineConnection` hook | `server/src/realtime/` (terminal namespace) |
| Round lifecycle | `src/online/useOnlineRound.ts` (state from server events only) | `server/src/rounds/` (single global round loop) |
| Result handling | `OnlineSpinner` animates to `winningNumber` from `spinStartAt`/`spinDurationMs`; mid-spin joiners compute current angle | `server/src/engine/` (pure, no I/O) |
| Player wallet | `src/online/usePlayerSession.ts`, `PlayerLoginPanel.tsx` (player code + PIN), balance display | `server/src/wallet/` |
| Machine accounting | — (never shown to players) | `server/src/accounting/` |
| Settings | `src/pages/Settings/OnlineSettings.tsx`: server values read-only, local sound toggle | Admin dashboard edits |
| Styles | `src/online/online.css`, only new `online-*` classes (login panel, balance, disconnect overlay) | — |
| Protocol types | `shared/protocol/` (imported by both; root `tsconfig.json` `include` gains `shared`) | same |

### 6.4 Wallet vs. machine accounting (kept separate)

- **Player wallet** (`server/src/wallet/`): `players`, `wallet_accounts` (one per player), `wallet_transactions` (append-only: `GRANT`, `BET_DEBIT`, `WIN_CREDIT`, `ADJUST`, `REVERSAL`). Balance = sum of transactions; a cached balance column is updated in the same transaction. Virtual points are granted by operators/admins only; no purchase or redemption paths exist.
- **Machine accounting** (`server/src/accounting/`): `machine_ledger`, `machine_daily_totals`. Keyed by machine, never by player. Feeds the result engine and dashboards.
- The **engine reads machine accounting only** and never reads wallet balances or player identity.
- Players identify on the terminal with an operator-issued player code + PIN. A player can play on any machine; their bets count toward the machine they were placed on.
- Bet flow (one DB transaction): validate round `OPEN` and points ≥ 1 → check wallet balance → insert `bets` → insert `BET_DEBIT`. Each request carries a client UUID (`requestId`, unique) so a resend after reconnect cannot double-debit.
- Settlement flow (one DB transaction per round): write `round_results` → `WIN_CREDIT` per winning bet → one `machine_ledger` row per machine with bets → update `machine_daily_totals`. The wallet module and accounting module each expose their own function; the round module calls both inside the shared transaction.
- Bet removal before lock: `REVERSAL` transaction, bet marked cancelled. After lock, no removal.

### 6.5 Offline behaviour guarantees
- `VITE_GAME_MODE=offline` builds produce the current app: same routes, same components, no network, no CSP change, no new IPC used.
- No existing `settings` key, table or IPC channel is renamed, removed or reinterpreted.
- Horse Race and Lucky Card import nothing from `src/online/` or `shared/`.

### 6.6 Regression risks and mitigations

| Risk | Mitigation |
|---|---|
| Editing shared `game-engine/*` breaks Horse/Lucky | Rule: no edits to `src/game-engine/**`; review diff for that path every sprint |
| Copied Spinner layout drifts from offline | Online page reuses the same sub-components and class names; JSX copied once, visual check against offline side by side |
| CSS changes leak into other games | No edits to `global.css`; new classes only with `online-` prefix in `online.css` |
| Router change breaks navigation | Only the Spinner and Settings route elements change, behind the mode flag |
| CSP blocks something in offline mode | CSP injected only when mode is online |
| `tsconfig` `include` change affects build | Only adds `shared`; no compiler option changes |
| New dependency (`socket.io-client`) bloats or breaks build | Renderer-only dependency; `server/` has its own `package.json`, excluded from `build.files` |
| Local `spinner.*` settings misread online | Online code never reads `spinner.*`; uses `online.*` keys only |
| Double debit on reconnect | Unique `requestId` per bet |
| Wallet and accounting coupling | Separate modules and tables; engine has no access to wallet tables |
| Late join / reconnect mid-spin | Angle computed from `spinStartAt` + clock offset; fallback timer uses server end time |

## 7. Desktop ↔ backend integration architecture (Prompt 1.4)

### 7.1 Transport split
- **REST (Fastify, `/api/v1`)**: terminal activation and tokens, player login/logout, history, published rules, dashboards, admin, reports. Request/response, cacheable, no live state.
- **Socket.IO namespace `/terminal`**: everything time-critical in the game: round state, clock sync, bets, cancellations, results, balance updates. All client→server events use acks.
- **Socket.IO namespace `/dashboard`**: live round and machine status for dashboards (read-only push).
- Server: single process, port `4000` locally. Payloads validated with JSON schemas at the edge; shared TS types in `shared/protocol/`.

### 7.2 Authentication
**Terminal (machine)**
1. Admin registers a machine (existing license machine ID) → server issues a one-time **activation code** (expires 24 h).
2. Electron **main process** calls `POST /api/v1/terminals/activate {machineId, activationCode}` → `{terminalId, terminalSecret}`. The secret is encrypted with Electron `safeStorage` and stored in local `settings` (`online.terminal.*`). The server stores only a hash.
3. Main process exchanges the secret for a short-lived **terminal JWT** (`POST /api/v1/terminals/token`, 15 min, auto-refreshed). The renderer gets only the JWT via IPC `terminal.getToken()`; it never sees the secret.
4. The JWT authenticates the `/terminal` socket handshake and terminal REST calls. Deactivated machines are refused at handshake and disconnected live.

**Player**
- `POST /api/v1/players/login {playerCode, pin}` (needs terminal JWT) → player session token bound to that terminal. One active session per player; logging in elsewhere ends the old one.
- Session idle timeout 10 min; 5 wrong PINs lock the player for 15 min. PINs stored hashed (argon2).
- On the socket: `player:attach {sessionToken}` / `player:detach`. Bets require an attached player.

**Dashboard users**
- `POST /api/v1/auth/login {email, password}` → httpOnly session cookie. Roles `ADMIN`, `OPERATOR`. Operators are scoped to their machines (`operator_machines`) in every query.

### 7.3 Round lifecycle and clock
Server-owned timeline, persisted on the `rounds` row (`opensAt`, `locksAt`, `resolvedAt`, `spinStartAt`, `spinEndsAt`, `settledAt`, `phase`, `configVersion`, `ruleVersion`).

| Phase | Duration (config) | Server action |
|---|---|---|
| `OPEN` | `roundSeconds` (default 900, configurable) | Accept bets/cancels |
| `LOCKED` | `lockMs` 5000 | Reject bets |
| `RESOLVING` | < 1 s | Run engine; **commit result + settlement in one transaction** |
| `SPINNING` | `spinDurationMs` 6500–7500 (seeded) | Broadcast result timing |
| `SETTLED` | `revealHoldMs` 5000 | Reveal wins per terminal; then open next round |

- One global loop. A Postgres advisory lock makes sure only one server instance drives rounds.
- **Clock sync**: on connect the client sends 5 `clock:ping {t0}`; ack returns `{t0, serverTime}`. Offset from the lowest-RTT sample: `offset = serverTime − (t0 + t1)/2`. Repeated every 30 s. All countdowns use `serverNow = Date.now() + offset`.

### 7.4 Bets, cancellation, wallet settlement
(Rules from 6.4; this section is the wire flow.)
- `bet:place {requestId, roundId, number, points}` → ack `{ok, bet, balance}` or `{ok:false, code}`.
- `bet:cancel {requestId, betId}` and `bet:clear {requestId, roundId}` (all own bets in the round) → ack with new balance. OPEN only.
- `requestId` (UUID) is unique per terminal; a repeat returns the original ack (no second debit).
- Limits in config: `minBet` 1, `maxBetPerNumber`, `maxBetPerRound` per player.
- **Commit-then-reveal**: wallet credits and machine ledger rows are committed in `RESOLVING`; terminals learn the outcome only at `spinStartAt` (`round:result`) and see wins at `spinEndsAt` (`round:settled`). A crash mid-spin can't lose or change a result.
- **Expired-round rule**: a bet or cancel is rejected with `ROUND_EXPIRED` if its `roundId` is not the current round or server time ≥ `locksAt`, including resends after reconnect.
- Error codes: `ROUND_NOT_OPEN`, `ROUND_EXPIRED`, `ROUND_MISMATCH`, `INVALID_NUMBER`, `INVALID_POINTS`, `LIMIT_EXCEEDED`, `INSUFFICIENT_BALANCE`, `BET_NOT_FOUND`, `PLAYER_REQUIRED`, `SESSION_EXPIRED`, `TERMINAL_DISABLED`.

### 7.5 Result → wheel animation sync
- `round:result {roundId, winningNumber, spinStartAt, spinDurationMs, ruleVersion}` is sent to all terminals at `spinStartAt`.
- Client: `target = calculateSpinTargetRotation({currentRotation, winningNumber})`; animates with `remaining = spinStartAt + spinDurationMs − serverNow`.
- `remaining < 1000 ms` (late join/reconnect): skip animation, snap to the final angle, show result.
- `SpinnerWheel` `onTransitionEnd` stays the normal end trigger; the fallback timer is set to the server `spinEndsAt` instead of a local duration.
- Same number, same end time on every terminal; only the start angle differs per machine (cosmetic).

### 7.6 Disconnect, reconnect, recovery, restart
- **Disconnect**: overlay "Reconnecting…", bet inputs disabled, wheel continues any spin already in progress. No offline queue.
- **Reconnect**: Socket.IO backoff 1 → 10 s; re-handshake with a fresh JWT; client emits `state:sync` → ack is a full snapshot: round row, own bets this round, balance, last result, recent history, active config/rule versions. UI rebuilds from the snapshot only.
- **Unconfirmed requests**: after `state:sync`, the client sends `bet:status {requestIds}` for every unacked bet/cancel. Server answers per request: `CONFIRMED` (apply bet + balance), `REJECTED` (show code), or `UNKNOWN` (never received). Only `UNKNOWN` requests for the **current OPEN round** are resent (same `requestId`); `UNKNOWN` requests for any other round are dropped and the player is told the round closed. The server still enforces the expired-round rule (7.4) on any resend.
- **Mid-round recovery by phase**: `OPEN` show bets + countdown; `LOCKED`/`RESOLVING` show "Locked"; `SPINNING` partial or snapped spin (7.5); `SETTLED` show result and wins.
- **Server restart**: on boot load the newest round: `OPEN` → keep `locksAt` (lock now if passed); `LOCKED` without result → resolve; result committed → continue timeline from stored timestamps; then broadcast `round:state`. Result and settlement are one transaction, so there is no half-settled state.
- **Player session after restart**: tokens are stateless JWTs + DB session row, so sessions survive restarts.

### 7.7 Warm-up and machine-wise reporting
- Every machine report row carries: `cumBet`, `cumWon`, `cumPayoutPct`, `retentionPct`, `band` (`PREFERRED` / `ACCEPTABLE` / `OUTSIDE`), `warmup {active, roundsDone, roundsRequired: 300}`.
- Period reports (day/week/month) come from `machine_daily_totals` with opening and closing cumulative balances (carry-forward visible).
- All-machine analysis: totals, distribution of machines by band, payout trend, warm-up count.
- Reports are read-only queries; they never feed back into the engine (engine reads `machine_ledger` cumulative state only).

### 7.8 Dashboards
- Separate React + Vite web app in `server/dashboard/`, built to static files served by Fastify at `/dashboard`. Not part of the Electron build.
- Uses REST + `/dashboard` socket for live view.
- **Operator**: own machines, live status (online/offline, current round bets), daily/weekly/monthly reports, player list and point grants for their players, published rules.
- **Admin**: all of the above for all machines, plus machine registration/activation codes, operators, `payout_config` and `result_rules` versions (a new version applies from the next round), all-machine analysis, audit log.
- Every write action goes to `audit_log` (actor, action, before/after).

### 7.9 Simulation (production-independent)
- CLI `server/src/sim/run.ts` (`npm run sim -- --machines 20 --days 30 --seeds 1,2,3,4,5`).
- Uses the same pure engine (`server/src/engine/`) and accounting logic with a **virtual clock**. No HTTP, Socket.IO, wallet tables or wall-clock waits.
- Synthetic bettor profiles per machine (bet size, number preference, bets per round, activity by hour), seeded.
- Isolated data: separate `SIM_DATABASE_URL`, schema `sim_<runId>`; refuses to run if the URL matches the live database.
- Output: per-machine and all-machine payout curves, band hit rates, warm-up convergence, per-seed summary (`server/sim-output/<runId>/`, gitignored).
- Budget: batched inserts and in-memory cumulative state; `--round-seconds` override lets the same run stress higher round counts. Target: full 5-seed run under 2–3 h.

### 7.10 API contracts

REST (`/api/v1`):

| Method & path | Auth | Purpose |
|---|---|---|
| `POST /terminals/activate` | activation code | Get `terminalId`, `terminalSecret` |
| `POST /terminals/token` | terminal secret | Get terminal JWT |
| `GET /terminals/me` | terminal | Machine status, active config/rule versions |
| `POST /players/login` / `POST /players/logout` | terminal | Player session |
| `GET /players/me/wallet` | player | Balance + recent transactions |
| `GET /spinner/history?limit=` | terminal | Recent results |
| `GET /spinner/rules` | public | Published result rules (current + versions) |
| `POST /auth/login` / `POST /auth/logout` | — | Dashboard session |
| `GET /machines` / `GET /machines/:id` | op/admin | Machines (scoped) |
| `POST /machines` / `POST /machines/:id/activation-code` / `PATCH /machines/:id` | admin | Register, activation, enable/disable |
| `GET /reports/machines/:id?period=&from=&to=` | op/admin | Machine report |
| `GET /reports/summary?period=&from=&to=` | admin | All-machine analysis |
| `GET/POST /players`, `POST /players/:id/grants` | op/admin | Players, point grants |
| `GET/POST /config/payout` | admin | Versioned payout config |
| `GET/POST /rules` | admin | Publish rule versions |
| `GET /audit` | admin | Audit log |
| `GET /health` | public | Liveness |

Socket.IO `/terminal`:

| Direction | Event | Payload |
|---|---|---|
| C→S | `clock:ping` | `{t0}` → `{t0, serverTime}` |
| C→S | `state:sync` | — → snapshot |
| C→S | `player:attach` / `player:detach` | `{sessionToken}` |
| C→S | `bet:place` / `bet:cancel` / `bet:clear` | see 7.4 |
| C→S | `bet:status` | `{requestIds}` → `{statuses}` (see 7.6) |
| S→C | `round:state` | full round snapshot (on change/restart) |
| S→C | `round:opened` | `{roundId, opensAt, locksAt}` |
| S→C | `round:locked` | `{roundId}` |
| S→C | `round:result` | see 7.5 |
| S→C | `round:settled` | `{roundId, winningNumber, myWins[], balance}` (per terminal) |
| S→C | `wallet:balance` | `{balance}` |
| S→C | `history:update` | `{latest}` |
| S→C | `config:update` | `{configVersion, ruleVersion, multiplier, roundSeconds}` |
| S→C | `session:ended` | `{reason}` |

Socket.IO `/dashboard` (S→C only): `round:state`, `machine:status`, `machine:totals`.

### 7.11 Data ownership

| Data | Owner | Desktop role |
|---|---|---|
| Rounds, phases, timing, results, rule/config versions | Server | Display only |
| Bets, wallet, transactions, balances | Server | Request + display |
| Machine ledger, daily totals, reports | Server | Never shown on terminal |
| Players, operators, machines, audit | Server | — |
| License, machine ID | Desktop (existing) | Unchanged |
| Terminal secret | Desktop main process (encrypted) | Never in renderer |
| Sound preference, backend URL (build), UI state | Desktop | Local only |

## 8. Online development skeleton (Prompt 1.5)

Inert: nothing imports these files yet, so offline builds and all three games are unaffected.

| Path | Purpose |
|---|---|
| `.env.example` | `VITE_GAME_MODE=offline` (default), `VITE_BACKEND_URL=http://localhost:4000` |
| `.gitignore` | Adds `.env`, `.env.local`, `server/sim-output/` |
| `src/online/env.d.ts` | Types for the two Vite env vars (merges with `vite/client`) |
| `src/online/mode.ts` | `GAME_MODE`, `isOnlineMode()`; anything but `online` = offline |
| `src/online/config.ts` | Backend URL, `online.*` settings keys, reconnect and clock-sync constants |
| `shared/protocol/index.ts` | Wire types, event names, error codes, `bet:status` reconnect check |
| `server/README.md` | Module boundaries |
| `server/src/config/defaults.ts` | Default payout/round config: 9×, 1–10, 70%, bands, 900 s, warm-up 300 (configurable) |

Deferred to Sprint 2 (when first imported): server `package.json`/`tsconfig.json`, adding `shared` to root `tsconfig.json` `include`, `socket.io-client` dependency, router mode switch.

## 9. Sprint 1 exit criteria

- [x] Audit: branch, structure, stack, entry points, DB, build
- [x] Isolation plan for Horse Race / Lucky Card
- [x] Target architecture, result rules, accounting, data model, dashboards, simulation design
- [x] Routine technical decisions resolved (sections 4.3, 4.4, 4.6, 4.7)
- [x] Prompt 1.2: Spinner detailed audit and migration risks (section 5)
- [x] Prompt 1.3: Online Spinner isolation strategy (section 6)
- [x] Prompt 1.4: Desktop ↔ backend integration architecture (section 7)
- [x] Prompt 1.5: Online skeleton, mode config (default offline), protocol, 900 s configurable round, configurable warm-up, reconnect status check and expired-round rejection (sections 4.3, 4.7, 7.4, 7.6, 8)
- [x] No changes to `src/game-engine/**`, `global.css`, Spinner, Horse Race or Lucky Card
- [x] Sprint 1 complete. Not committed (awaiting approval)
