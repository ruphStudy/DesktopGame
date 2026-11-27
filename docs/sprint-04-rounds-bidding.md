# Sprint 4 — Centralized Round, Countdown & Bidding Engine

Branch `onlinegame`. Endpoints/events: `server/README.md`. Wire types: `shared/protocol/index.ts`.

## Round lifecycle

| Phase | Ends at | Scheduler action |
|---|---|---|
| `OPEN` | `locks_at` = `opens_at` + `roundSeconds` (900 s default) | Bids, cancels, clears accepted |
| `LOCKED` | `resolves_at` = `locks_at` + `lockMs` (5 s) | Everything rejected with `ROUND_EXPIRED` |
| `RESOLVING` | when the resolution hook returns a result | Calls `RoundResolution.resolve(tx, round, config)` (Sprint 6) |
| `SPINNING` | `spin_ends_at` | Sets `winning_number`, `spin_start_at` (+500 ms lead), `spin_ends_at` |
| `SETTLED` | + `revealHoldMs` (5 s) | Next round opens |

- One live round, enforced by the unique index `rounds_one_live_uq`; round creation uses `ON CONFLICT DO NOTHING`.
- Only one scheduler runs: Postgres advisory lock `727002` held on a dedicated connection. Other instances wait and retry every 5 s; if the leader's connection drops, the lock frees.
- Transitions are compare-and-set on `phase` inside a transaction holding the round row `FOR UPDATE`. They use the database clock (`now()`) and are checked every 250 ms, with catch-up of overdue steps in one pass.
- All timestamps and config/rule versions are stored on the round row. A restart resumes the same timeline; a round whose deadline passed during downtime locks immediately.
- **Sprint 4 default resolution is `PENDING_RESOLUTION`.** Rounds wait in `RESOLVING` with bids `ACTIVE` and no winning number, survive restarts, and no new round opens until Sprint 6 resolves them. Nothing is fabricated.

## Bid transactions

Each accepted request is one transaction:

1. Replay: an existing `client_requests` row (machine + `requestId`) returns the stored outcome.
2. Round `FOR SHARE`; reject unless `OPEN` and DB `now() < locks_at` (`ROUND_EXPIRED`; `ROUND_NOT_OPEN` when no round is open).
3. Validate number 1–10 and integer points ≥ `minBet`.
4. Wallet `FOR UPDATE`. Check per-player limits (`maxBetPerNumber`, `maxBetPerRound`) and balance.
5. Insert bid (unique machine + `requestId`), `BET_DEBIT` (idempotency key `bid:<id>:debit`), upsert `round_bid_totals` (round × machine × number), insert `client_requests` CONFIRMED.

- Cancel and clear: same round rule; bid `FOR UPDATE`, `ACTIVE` → `CANCELLED`, `REVERSAL` (key `bid:<id>:refund` plus unique (bid, type)), totals decremented.
- Rejections are stored as REJECTED so `bet:status` can report them.
- Lock order is round (share) → wallet → bids → totals. Locking the round (`FOR UPDATE`) waits for in-flight bids; later bids see `LOCKED`.
- Concurrent duplicate `requestId`s: the unique-index loser returns the winner's stored outcome.

## Real-time and privacy

- Broadcast to all terminals: `round:state {round, serverTime}` on every transition, plus `round:opened`, `round:locked` and `round:result` (SPINNING). Snapshots never contain bid data and hide the result until `SPINNING`.
- Per terminal only: bid acks, `wallet:balance`, and `state:sync` `myBets` (this machine + attached player). `bet:status` is scoped to the requesting machine. Cancel and clear only touch the caller's own bids on its own machine.
- `round:settled` (per-terminal wins) arrives with settlement in Sprint 6.
- Virtual points enter wallets only through operator/admin grants (`POST /players/:id/grants`, idempotent).

## Checklist

- [x] 4.1 Shared round, five phases, server IDs/timestamps/config versions, one live round
- [x] 4.2 Scheduler: configurable 900 s rounds, lock interval, single leader, no duplicate rounds, resolution interface
- [x] 4.3 `bet:place`: auth, 1–10, positive integer points, balance, limits, deadline, totals, idempotent request IDs
- [x] 4.4 Atomic debit; `bet:cancel` and `bet:clear` refund exactly once; no negative balance; expired rounds rejected
- [x] 4.5 Shared broadcasts with timestamps; per-terminal bids and wallet; `state:sync` and `bet:status` recovery; machine-scoped data; animation contract (`round:result`)
- [x] 4.6 Persisted lifecycle, restart recovery, concurrency, no fabricated results, unresolved rounds kept
- [x] 4.7 Targeted checks (28/28) and docs
- [ ] Commit (by user)

## Verification (2026-11-28, throwaway DB `gamezone_verify`, 45 s test rounds)

28/28 passed:
- One shared round on two terminals, server countdown and lock interval, result hidden.
- Debit, duplicate `requestId` with no second debit.
- Rejections: number 11, points 0 and 1.5, over-balance, unknown round.
- 11 concurrent bids on a 1000-point balance: exactly 10 accepted and the balance ends at 0.
- Machine/number totals.
- Cross-machine cancel blocked; terminal sees only its own bids.
- Cancel refunds once (duplicate and repeat). Clear refunds all. Totals decrement. Wallet ledger equals balance.
- `bet:status` returns CONFIRMED, REJECTED and UNKNOWN.
- Restart during OPEN keeps the same round, bids and balance.
- `round:locked` at the deadline; bid/cancel after lock → `ROUND_EXPIRED`.
- `RESOLVING` held with no result and no new round. Restart in `RESOLVING` keeps it.
- A second server instance waited for leadership and only one round existed.

Not exercised: `SPINNING` → `SETTLED` → next round. It needs the Sprint 6 resolution and is verified there.
