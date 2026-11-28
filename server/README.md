# Game Zone online backend

Fastify + Socket.IO + PostgreSQL. Local-first. Never bundled into the Electron app.
Design: `docs/sprint-01-architecture-and-isolation.md` §6–§7. Status: `docs/sprint-02-backend-foundation.md`, `docs/sprint-03-auth-connectivity.md`.

## Local setup

Requires Node 20+ (22 LTS recommended) and PostgreSQL 16 running locally.

```bash
cd server
npm install
cp .env.example .env                       # then set TERMINAL_JWT_SECRET=$(openssl rand -hex 32)
createdb gamezone_dev
createdb gamezone_sim
npm run migrate                            # dev DB: migrations + config v1 / rules v1
npm run migrate:sim                        # guarded simulation DB
npm run admin:create -- --email you@example.com   # first administrator; password typed (hidden) or piped on stdin
npm run dev                                # http://127.0.0.1:4000
```

Operator/admin web dashboard: `npm run dashboard:build`, then open http://127.0.0.1:4000/dashboard/ (see `docs/sprint-08-operator-dashboard.md`).

Checks: `curl localhost:4000/health`, `curl localhost:4000/health/ready`.
Compiled run: `npm run build && npm start`. Typecheck: `npm run typecheck`.

## REST (`/api/v1`)

| Method & path | Auth | Purpose |
|---|---|---|
| `GET /health`, `GET /health/ready` (no prefix) | — | Liveness, readiness |
| `GET /time` | — | Server time |
| `POST /terminals/activate` | activation code | `{machineCode, activationCode}` → `{terminalId, terminalSecret, machineName}` (secret shown once) |
| `POST /terminals/token` | terminal secret | `{terminalId, terminalSecret}` → `{token, expiresAt, refreshAfter}` (15 min; renew by calling again) |
| `GET /terminals/me` | terminal token | Machine identity, token expiry |
| `POST /players/login` | terminal token | `{playerCode, pin}` → `{sessionToken, player, balance, idleTimeoutSeconds}` |
| `POST /players/logout` | terminal + player | Ends session |
| `GET /players/me/wallet` | terminal + player | Balance + last 20 transactions |
| `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | dashboard cookie | Admin/operator session |
| `GET /operators`, `POST /operators` | admin | Operators |
| `POST /dashboard-users`, `PATCH /dashboard-users/:id` | admin | Create admin/operator users, deactivate |
| `GET /machines`, `GET /machines/:id` | admin / operator (own) | Machines |
| `POST /machines`, `PATCH /machines/:id` | admin | Register (license machine ID), rename, reassign operator |
| `POST /machines/:id/activation-code`, `DELETE …/activation-code` | admin | Issue (24 h, one-time) / revoke code |
| `POST /machines/:id/revoke` | admin | Disable machine, invalidate credentials, end sessions, disconnect |
| `GET /players`, `POST /players`, `PATCH /players/:id` | admin / operator (own) | Players: create, rename, deactivate, reset PIN, unlock |
| `POST /players/:id/grants` | admin / operator (own) | Grant virtual points `{amount, note?, idempotencyKey?}` |
| `GET /rounds/current` | terminal token | Shared round snapshot + server time |
| `GET /rounds/:id/verification` | public | Settled round: seed, commitment, engine, costs/input (strategy mode), recomputed number |
| `GET /spinner/rules` | public | Active published rules, version and result mode |
| `GET /reports/machines`, `GET /reports/machines/:id/periods` | admin / operator (own) | Cumulative + warm-up + band; day/week/month with carry-forward |
| `GET /dashboard/overview`, `GET /reports/periods` | admin / operator (own) | Overview; day/week/month/custom reports with opening/period/closing |
| `GET /machines/:id/rounds`, `GET /players/:id/transactions` | admin / operator (own) | Machine round history; player transactions |
| `GET /reports/summary`, `GET /analysis/rounds/:id` | admin | All-machine summary; outcome projection for a round (read-only) |

Terminal token: `Authorization: Bearer <token>`. Player session: header `X-Player-Session: <sessionToken>`. Dashboard: httpOnly `gz_session` cookie.

## Socket.IO

| Namespace | Auth | Events |
|---|---|---|
| `/terminal` | `auth: { token }` (terminal JWT) | C→S (ack): `clock:ping`, `state:sync`, `auth:refresh`, `player:attach`, `player:detach`, `bet:place`, `bet:cancel`, `bet:clear`, `bet:status`. S→C: `round:state`, `round:opened`, `round:locked`, `round:result`, `wallet:balance`, `session:ended`, `auth:expired`, `terminal:disabled`, `connection:replaced` |
| `/dashboard` | `gz_session` cookie | S→C: `machine:status` (admin: all; operator: own machines), `round:state` |

Rounds: one shared server round (OPEN 900 s → LOCKED 5 s → RESOLVING → SPINNING → SETTLED), single scheduler via advisory lock. Results: disclosed strategy mode `TARGET_BALANCED_V1` (default) or random mode `UNIFORM_RANDOM_V1`, commit-reveal seed, atomic settlement; switch with `npm run config:engine -- <MODE> [--sim]` (`docs/sprint-06-result-settlement.md`). S→C also `round:settled`, `history:update`.

Heartbeat = Socket.IO ping/pong every 10 s; `last_seen_at` flushed every 30 s; expired tokens are disconnected unless renewed with `auth:refresh`. One live socket per machine (a newer one replaces the older).

## Modules

| Path | Responsibility |
|---|---|
| `src/env.ts` | Environment validation |
| `src/db/` | Pool, transactions, migrations, simulation guard |
| `src/auth/` | Hashing, terminal tokens, dashboard sessions/RBAC |
| `src/machines/`, `src/players/` | Registration/activation/revocation; player management, login, sessions |
| `src/config/`, `src/accounting/`, `src/wallet/` | Sprint 2 foundation |
| `src/api/`, `src/realtime/` | REST routes, Socket.IO |
| `src/cli/` | `admin:create` |
