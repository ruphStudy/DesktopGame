# Sprint 2 — Central Backend & Database Foundation

Branch `onlinegame`. Spec: `sprint-01-architecture-and-isolation.md`. Setup and commands: `server/README.md`.

## Database schema (`server/migrations/001_init.sql`)

| Area | Tables / views | Key protections |
|---|---|---|
| Organisation | `operators`, `dashboard_users` (ADMIN / OPERATOR) | Case-insensitive unique email; operator users must have an operator, admins must not |
| Machines | `machines`, `machine_activation_codes` | Unique `machine_code` (license machine ID); ACTIVE needs a secret hash; one open activation code per machine |
| Players | `players`, `player_sessions` | Unique `player_code`; one active session per player |
| Wallet (player-keyed) | `wallet_accounts`, `wallet_transactions` | Balance ≥ 0; sign rules per type; one debit/credit/reversal per bid; unique `idempotency_key`; append-only |
| Config & rules | `payout_config`, `result_rules` | Versioned; exactly one active each; validation fixes 1–10 and 9× |
| Rounds | `rounds`, `bids`, `round_results` | Exactly one unsettled round (shared global round); numbers 1–10; points > 0; bids unique per (machine, `request_id`) |
| Idempotency | `client_requests` | PK (machine, `request_id`); backs `bet:status` after reconnect |
| Machine accounting (machine-keyed) | `machine_accounts`, `machine_ledger`, `machine_daily_totals`, views `machine_weekly_totals`, `machine_monthly_totals` | Cumulative never reset; ledger unique per (machine, round) and append-only; daily closing = opening + day (CHECK); next day opens at previous closing |
| Audit | `audit_log` | Append-only |

Wallet tables and accounting tables share no foreign keys; the engine/accounting code never reads wallets.

## Checklist

- [x] 2.1 `server/` project: Node + TypeScript + Fastify + Socket.IO, scripts, bootstrap, graceful shutdown
- [x] 2.2 Schema + migration runner (ordered, transactional, advisory lock)
- [x] 2.3 Env validation, pool, transaction helper, dev/simulation DB config, simulation guard, `.env.example`
- [x] 2.4 Versioned server config seeded from approved defaults (9×, 1–10, 900 s, configurable warm-up and bands); machine accounting with carry-forward; separate wallet module. No result selection or settlement yet
- [x] 2.5 `/health`, `/health/ready`; startup and migrations verified; setup documented
- [x] Offline Spinner, Horse Race, Lucky Card, `src/game-engine/**`, `global.css` untouched
- [ ] Commit (by user)

## Verification (2026-11-28, local PostgreSQL 16.14, Node 20.19)

- Typecheck clean.
- `migrate` on `gamezone_dev` and `gamezone_sim`: applied `001_init.sql`; rerun reports up to date. Config v1 (900 s, 9×) and rules v1 active.
- Simulation guard refuses `SIM_DATABASE_URL` pointing at `gamezone_dev`.
- Server start: `/health` 200, `/health/ready` 200 `ready`; Socket.IO mounted; SIGINT shuts down cleanly.
- Rolled-back accounting check: carry-forward across a day and a month boundary correct; wallet idempotency returns the original transaction; ledger update rejected as append-only.

Note: npm warns that a transitive `cookie@2.0.2` declares Node ≥ 22; server runs on Node 20.19. Node 22 LTS recommended for deployment.
