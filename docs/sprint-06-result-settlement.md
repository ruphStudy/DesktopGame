# Sprint 6 — Common Result & Reward Settlement Engine

Branch `onlinegame`.

## Result modes (`server/src/engine/result.ts`, pure, versioned)

`ResultEngine { id, version, usesBids, select(ctx) }` plus a registry; the config key `resultEngine` picks the mode per config version. Both modes share the commit-reveal seed:
- **Round open:** a 256-bit secret seed (`round_seeds`) is drawn and `seedCommitment = SHA-256(seed)` is published in every snapshot, before any bid.
- **Settlement:** the seed is revealed. `GET /api/v1/rounds/:id/verification` (public) re-verifies the commitment and recomputes the number.

### `TARGET_BALANCED_V1` — approved strategy mode (default, `usesBids: true`)

Disclosed, bid-dependent selection. It reuses the Sprint 5 all-machine analysis (`analyzeOutcomes`) to project every number 1–10, then picks the number with the lowest **published cost**:

```
cost(n) = Σ_m  s_m · k_m · [ D(p_m, T_m)² + 4 · D(p_m, A)² ]   +   0.5 · D(P, Pref)²
```

| Symbol | Meaning |
|---|---|
| m | each **participating** machine (bids this round); idle machines are unaffected |
| p_m | m's projected cumulative payout % if n wins (cumulative won ÷ cumulative bid, carry-forward) |
| s_m | m's share of projected cumulative bid volume among participating machines |
| k_m | 1, or `warmup.weight` (0.5) while m is in warm-up |
| T_m | preferred band 65–75 %, or acceptable band 60–80 % during warm-up |
| A / Pref | acceptable 60–80 % / preferred 65–75 % |
| D(x, band) | percentage points outside the band (0 inside) |
| P | projected volume-weighted network payout % (all machines) |

- **Ties** (cost within 1e-9 of the minimum, e.g. every in-range number, or a zero-bid round where all costs are 0) are drawn with `HMAC-SHA256(seed, "<roundId>:tie:<counter>")`, rejection-sampled.
- **Audit:** per round, `round_results` stores the machine-keyed input snapshot (no player or wallet data), every number's cost, the tie set, the seed, and engine id/version. The verification endpoint publishes costs, tie set and input, and recomputes the result; a tampered input fails.
- **Separation:** analysis and costs read only machine totals and bids per number. No player identities, wallet balances or hidden inputs.

### `UNIFORM_RANDOM_V1` — random mode (supported, `usesBids: false`)

`number = 1 + (first HMAC-SHA256(seed, "<roundId>:<counter>") uint32 < 4294967290) mod 10`, each number exactly 1/10, bids ignored. Long-run payout is about 90% (9 × 1/10); payout figures are reporting only.

### Switching modes

`npm run config:engine -- TARGET_BALANCED_V1|UNIFORM_RANDOM_V1 [--sim]` publishes a new config + rules version (history kept; applies from the next round). Dev and sim DBs: v3 active = `TARGET_BALANCED_V1`; v1 and v2 are kept.

## Published rules (generated per mode from the config version)

- **Both modes:** virtual points only (no purchase or redemption); one shared round and number; stake deducted at bid time; win credited 9× with no separate stake return; cancel refunded once.
- **Strategy mode:** states **"THE WHEEL IS NOT RANDOM"** and that results depend on all machines' bids. It describes the rule in plain words: closest to 70% payout / 30% retention, 65–75 best, outside 60–80 penalised most, larger machines count more. It explains what that means for players, warm-up (rounds + points, 50% weight), seeded ties and the commitment, and that targets are long-run and **not guarantees**. It makes no equal-odds claim.
- **Random mode:** 1 in 10 chance, 90% average, reports and warm-up don't affect results.
- `GET /api/v1/spinner/rules` (public) returns the active rules, version and mode for terminals and dashboards.

## Settlement (`server/src/rounds/settlement.ts`)

Runs inside the scheduler's RESOLVING transaction (round row `FOR UPDATE`, bids frozen). It is all-or-nothing:
1. Load the seed; build the machine-keyed analysis input; check `round_bid_totals` against ACTIVE bids (any mismatch aborts).
2. Select the number; derive the spin duration.
3. `ACTIVE` bids → `WON` (`winning_points = 9 × points`) or `LOST`. Cancelled bids are untouched. One `WIN_CREDIT` per won bid (key `bid:<id>:win` plus unique (bid, type)).
4. `recordMachineRound` per participating machine: ledger row (unique machine × round), cumulative totals, daily totals with carry-forward, warm-up completion on rounds and volume. Checks won = 9 × bets on the number.
5. Insert `round_results`: number, seed, commitment, engine id/version, config/rule versions, spin duration, input snapshot plus SHA-256, per-number bets, per-outcome summary, totals, and analysis (selected outcome deviations, feasibility, `noCommonOutcomeSatisfiesAll`, diagnostics, `targetsAreGuarantees: false`). Then an audit log entry.
6. The scheduler sets `winning_number` and spin timestamps in the same transaction, then commits and broadcasts.

Any error rolls everything back, and the round stays RESOLVING and is retried with the same seed. Empty rounds still draw and record a result, with no credits and no ledger rows.

## Finality and duplicate protection (migration `004_results_settlement.sql`)

- `round_results` is append-only (trigger). `rounds.winning_number` and `seed_commitment` can't change once set; a SETTLED round can't leave SETTLED.
- WON, LOST and CANCELLED bids are final (trigger).
- Wallet: unique `(bid_id, type)` plus idempotency keys. Ledger: unique `(machine_id, round_id)` and append-only.

## Lifecycle

OPEN (900 s) → LOCKED (5 s) → RESOLVING (settle + commit) → SPINNING (`round:result {winningNumber, spinStartAt, spinDurationMs}` to all terminals, start 0.5 s after commit) → SETTLED at spin end (`round:settled {myWins, balance}` per terminal, `wallet:balance`, `history:update`) → next OPEN after 5 s.

## Config versions

On boot and on `npm run migrate`, `upgradeActiveConfig` publishes a new version when the active one lacks `warmup.minBetVolume` or `resultEngine`. It fills them from defaults (10,000 points, `UNIFORM_RANDOM_V1`) and regenerates the rules. Older versions are kept.
- Dev DB: v1 (Sprint 2) is kept; v2 is active (10,000-point volume threshold, random engine, new rules).
- Sim DB: same.
- Rounds settle with their own `config_version`, never the newer active one.

## Recovery

| Crash point | Behaviour |
|---|---|
| During RESOLVING / settlement | Transaction rolls back; round stays RESOLVING; retried with the same seed and result |
| During SPINNING | Timestamps persisted; continues to SETTLED; nothing re-credited |
| During SETTLED hold | Next round opens after the hold from `settled_at` |

## Checklist

- [x] 6.1 Versioned engine interface; analysis reused for audit only; independent of players and wallets; rules accurate; targets not guarantees
- [x] 6.2 One common 1–10 number; secure commit-reveal random; persisted before broadcast; immutable; extensible; analysis separate
- [x] 6.3 Exactly 9× credit, no separate stake return, cancelled excluded, once per bid, atomic, full rollback
- [x] 6.4 Machine cumulative, daily totals, warm-up progress, carry-forward; new config version with both warm-up thresholds; history kept
- [x] 6.5 RESOLVING → SPINNING → SETTLED → OPEN; result/spin broadcast; all terminals in sync; empty rounds
- [x] 6.6 Engine version and audit data persisted; crash recovery; no duplicate credits or ledger rows; reusable engine; deviations and infeasibility recorded
- [x] 6.7 Essential verification (random mode 24/24; strategy mode 25/25 end-to-end + 12/12 engine)
- [ ] Commit (by user)

## Verification (2026-11-28, throwaway DB, 30 s test rounds, 2 terminals)

**Strategy-mode revision:**
- Engine checks 12/12: zero-bid → 10-way seeded tie; a heavily-bid number avoided near the top of the band; a payout-raising number chosen below the range; chosen number = minimum cost; larger machine weighs more; deterministic; ties vary by seed; verification recomputes and a tampered input fails; refuses to run without input; random mode unchanged; strategy rules disclose bid-dependence without odds claims.
- End-to-end 25/25: the random-mode suite below re-run with the upgraded config in strategy mode, plus a check that the chosen number has the minimum published cost and the heavily-bid numbers were avoided. Public verification recomputes from the published input and costs.

**Random mode (original run):**

24/24 passed:
- Legacy config upgraded to a new version with history kept; active rules describe the random draw, 1 in 10, 90% and not guarantees.
- Commitment shown at open; identical number and spin timing on both terminals; result persisted before broadcast.
- 9× credit (10 × 100-point bids → 900 credited, balance 9,900); other terminal correct; cancelled bid excluded; one credit per winning bid; ledger per machine.
- Public verification passes; audit fields stored; 5/5 tamper and duplicate attempts blocked.
- Empty round settled with nothing credited; consecutive automatic rounds.
- Injected totals mismatch → full rollback, round held in RESOLVING, then resolved after the fix.
- SIGKILL during SPINNING → recovered to SETTLED with no duplicates, then the next round opened.
- Warm-up transition (2 rounds + 1,500 points); cumulative = Σ ledger = Σ daily totals; wallet = Σ transactions; config/rule versions consistent; every settled round verifiable.

## Remaining differences vs. the approved strategy specification (Sprint 1 §4.2–4.5)

| Spec item | Current implementation | Status |
|---|---|---|
| Rising penalty between preferred and acceptable band, steep outside | Quadratic distance to target band + 4× quadratic outside acceptable | Implemented (formula fixed and published) |
| Small term pulling the all-machine ratio toward 70% | Network term is distance to the 65–75 band; **no pull toward exactly 70% inside the band** (in-band numbers tie and are drawn) | Deliberate difference; can be added as `TARGET_BALANCED_V2` |
| Candidates "within a tolerance" of the minimum are drawn | Tolerance 1e-9 (exact ties only) | Narrower than spec wording; tunable in a new engine version |
| Weight machines by `cumBet` | Weight = share of projected cumulative bid volume (cumBet + round bet) among participating machines | Equivalent intent |
| 70% target reached over time | Not yet demonstrated: depends on bid patterns; concentrated or equal bids can make targets unreachable (flagged as `TARGET_UNREACHABLE_THIS_ROUND` / `NO_COMMON_OUTCOME_*`) | To validate in the Sprint 10 30-day simulation |
| Rules shown in the terminal rules panel and on dashboards (§4.5) | Text generated and served by `GET /api/v1/spinner/rules` | Terminal panel: Sprint 7; dashboards: later sprints |
| Admin publishes config/rule versions (`GET/POST /config/payout`, `/rules`, §7.10) | CLI `config:engine` only | Admin API/UI pending (dashboard sprints) |
| Round snapshot rule version on terminals | `ruleVersion` and `seedCommitment` in every snapshot | Implemented |
