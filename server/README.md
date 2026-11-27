# Game Zone online backend

Fastify + Socket.IO + PostgreSQL. Local-first. Never bundled into the Electron app.
Design: `docs/sprint-01-architecture-and-isolation.md` §6–§7. Sprint 2 status: `docs/sprint-02-backend-foundation.md`.

## Local setup

Requires Node 20+ and PostgreSQL 16 running locally.

```bash
cd server
npm install
cp .env.example .env
createdb gamezone_dev
createdb gamezone_sim
npm run migrate        # dev DB: applies migrations, seeds config v1 + rules v1
npm run migrate:sim    # simulation DB (guarded: must differ from DATABASE_URL, name contains "sim")
npm run dev            # http://127.0.0.1:4000 (watch mode)
```

Check: `curl localhost:4000/health` and `curl localhost:4000/health/ready`.
Production-style run: `npm run build && npm start`. Typecheck: `npm run typecheck`.

## Endpoints (Sprint 2)

| Path | Purpose |
|---|---|
| `GET /health` | Liveness (no dependencies) |
| `GET /health/ready` | 200 when DB reachable, no pending migrations, active config present; else 503 |
| Socket.IO `/terminal`, `/dashboard` | Mounted; refuse all connections until auth (Sprint 3) |

## Modules

| Path | Responsibility |
|---|---|
| `src/env.ts` | Environment validation (zod) |
| `src/db/` | Pool, transactions (retry on serialization/deadlock), migration runner, simulation DB guard |
| `migrations/` | Ordered SQL migrations (`NNN_name.sql`) |
| `src/config/` | Approved defaults, validation (fixed 1–10, 9×), versioned config + published rules |
| `src/accounting/` | Machine ledger, cumulative totals, daily carry-forward, bands, warm-up status |
| `src/wallet/` | Player wallet transactions (separate from machine accounting) |
| `src/api/` | REST routes |
| `src/realtime/` | Socket.IO namespaces |
| `src/engine/`, `src/rounds/`, `src/sim/`, `dashboard/` | Later sprints |
