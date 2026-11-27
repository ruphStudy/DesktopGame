# Sprint 3 — Machine Registration, Connectivity & Authentication

Branch `onlinegame`. Endpoints, events and setup: `server/README.md`. Wire types: `shared/protocol/index.ts`.

## Authentication flow

1. **Register (admin):** `POST /machines` with the license machine ID (12 hex, same as `electron/license/machineId.ts`) and operator → `PENDING`.
2. **Activation code (admin):** one-time, 24 h, 60-bit code `XXXX-XXXX-XXXX`; issuing a new one revokes the previous; stored as SHA-256 only.
3. **Activate (terminal main process):** `POST /terminals/activate` → `terminalSecret` returned once; server stores SHA-256 only, bumps `secret_version`, sets `ACTIVE`. Re-activating an active machine rotates the secret and drops its socket.
4. **Token (terminal main process):** `POST /terminals/token` with the secret → HS256 JWT (15 min, `refreshAfter` at 10 min). Every REST call and socket handshake re-checks `ACTIVE` and `secret_version`, so revocation is immediate.
5. **Renderer (Sprint 7):** gets only the JWT via IPC; uses it for the socket (`auth.token`) and `auth:refresh`. The secret stays in the main process (Electron `safeStorage`).
6. **Player:** `POST /players/login` (terminal token + code + PIN) → opaque session token (SHA-256 stored). Player must belong to the machine's operator.
7. **Dashboard:** `POST /auth/login` → httpOnly, SameSite=Strict `gz_session` cookie (Secure in production). First admin via `npm run admin:create` (password from stdin; nothing hardcoded).

## Security summary

| Control | Rule |
|---|---|
| PIN / password hashing | scrypt (N=16384, r=8, p=1, 16-byte salt); constant-time compare; dummy verify for unknown accounts |
| Random credentials | 256-bit terminal secrets and session tokens, SHA-256 at rest |
| PIN rules | 4–8 digits; 5 failures → 15 min lock; operator can unlock or reset PIN |
| Dashboard lockout | 5 failures → 15 min; passwords ≥ 12 chars |
| Player sessions | One active per player and one per terminal; idle timeout 30 min (`PLAYER_IDLE_MINUTES`, kept above the 900 s round); logout; ended on revoke, deactivation, PIN reset, operator reassignment |
| Dashboard sessions | 8 h absolute, 30 min idle; revoked on logout and user deactivation |
| RBAC | ADMIN: everything. OPERATOR: own machines and players only (other operators' records return 404); no machine registration, activation, revocation, operators or users |
| Revocation | `DISABLED`, secret cleared, `secret_version` bumped, open codes revoked, sessions ended, socket gets `terminal:disabled` and is dropped |
| Logging | Authorization, cookie and player-session headers redacted |
| Audit | Registration, activation, codes, revocation, users, operators, players, logins |

Routine decisions: scrypt instead of argon2 (built into Node, no native module in the build); player idle timeout 30 min instead of 10 because rounds are 900 s; one player per terminal at a time (new login ends the previous one with `REPLACED`).

## Connection contract for desktop (Sprint 7)

- Main process: activate once, store secret with `safeStorage`; renew token at `refreshAfter`; send new token to renderer.
- Renderer: `io(BACKEND_URL + "/terminal", { transports: ["websocket"], auth: { token } })`; on connect `clock:ping` ×5, then `state:sync`, then `player:attach` if a session token is held; send `auth:refresh` when a new token arrives.
- Handle `auth:expired` (get a new token and reconnect), `terminal:disabled` (stop, show activation screen), `connection:replaced` (stop reconnecting), `session:ended` (show player login).

## Checklist

- [x] 3.1 Registration, operator assignment, license machine ID, activation codes (expiry, one-time, revoke), hashed credentials
- [x] 3.2 Activation and token endpoints, 15 min tokens with renewal, active/version checks, revoked terminals refused, secret never sent after activation
- [x] 3.3 Player code + PIN, scrypt, one session per player, idle expiry, logout, lockout, wallet balance
- [x] 3.4 Admin/operator login, RBAC, operator scoping, admin bootstrap CLI
- [x] 3.5 Authenticated `/terminal` and `/dashboard`, heartbeat, online/offline + last seen, reconnect recovery, clock sync, desktop contract
- [x] 3.6 Targeted checks (45/45 passed), docs updated
- [x] No round scheduling, bidding, result selection, settlement or dashboard UI
- [x] Offline games, `src/game-engine/**`, `global.css`, `electron/` untouched
- [ ] Commit (by user)

## Verification (2026-11-28)

Throwaway database `gamezone_verify` (created, migrated, dropped). 45 checks passed: admin/operator login and wrong password; RBAC and operator isolation; registration and duplicate rejection; activation (wrong, one-time, revoked code); token issue, 15 min expiry, wrong secret; player login across operators, 5-PIN lockout, unlock, wallet; sockets without credentials refused; dashboard presence events; clock sync; state snapshot (9×, 900 s); token renewal; connection replacement; reconnect with player session recovery; revocation (REST, token issue, socket, player session); dashboard logout. Server shut down cleanly and left no machine marked online. Compiled build and compiled migrate verified.
