# Sprint 5 — Warm-up & Cumulative Payout Analysis Engine

Branch `onlinegame`. No result selection or settlement in this sprint; the analysis only reports.

## Modules

| File | Role | I/O |
|---|---|---|
| `server/src/accounting/metrics.ts` | Formulas: payout %, retention %, retained points, bands, distance to band, warm-up status | Pure |
| `server/src/accounting/ledger.ts` | `recordMachineRound` (Sprint 2) now completes warm-up on rounds **and** volume | DB (called by settlement) |
| `server/src/accounting/reports.ts` | Cumulative per machine (`machine_accounts`), network summary, day/week/month periods with opening/closing | DB read-only |
| `server/src/engine/analysis.ts` | `analyzeOutcomes(input)`: projects all 10 outcomes, target-range analysis, feasibility, diagnostics | **Pure, deterministic** (no DB, network, clock, randomness, players or wallets) |
| `server/src/engine/snapshot.ts` | `buildAnalysisInput(db, roundId)`: reproducible, machine-keyed input snapshot | DB read-only |
| `server/src/api/reportRoutes.ts` | REST reporting and analysis endpoints | DB read-only |

## Formulas

- Payout % = won ÷ bet × 100. Retention % = 100 − payout % (negative when payout > 100%). Retained = bet − won.
- Cumulative figures come from `machine_accounts` and are never reset, so carry-forward survives days, weeks, months and restarts. Period figures come from `machine_daily_totals`, with weekly/monthly views on ISO weeks and calendar months. Each period shows opening and closing cumulative totals; reports never write.
- Network figures: **volume-weighted** (Σwon ÷ Σbet) and the **unweighted mean** of machine percentages.
- Projection for outcome *n* on machine *m*: `projCumBet = cumBet + roundBet`, `projCumWon = cumWon + 9 × bets[n]`.
- Deviation = projected payout − 70 (percentage points). Band: preferred 65–75, acceptable 60–80, else outside.
- Target band: acceptable during warm-up, preferred after. Feasibility is judged on participating machines; idle machines only affect network figures.

## Warm-up configuration

| Key | Default | Meaning |
|---|---|---|
| `warmup.rounds` | 300 | Settled rounds with bids on the machine |
| `warmup.minBetVolume` | 10,000 | Cumulative bid points on the machine |
| `warmup.weight` | 0.5 | Cost weight during warm-up (used by Sprint 6) |

- Warm-up ends when **both** thresholds are met. `warmup_completed_at` is then set once and never cleared: no daily restart, none after inactivity or reconnect, and later threshold increases don't reopen it.
- New machines start with no account row, so they are in warm-up.
- Thresholds are per config version, so Sprint 10 simulation can override them (`withOverrides`).
- Config versions published before Sprint 5 lack `minBetVolume` and read it as 0 (rounds-only). Publish a new version to apply 10,000.
- Published rules text (new versions) states both thresholds, that warm-up happens once, that the wheel is not random, and that targets are not guarantees.

## Analysis output (per round, every number 1–10)

- Per outcome: round payout and its percentage of the round. Network projected bet/won, weighted payout and retention, mean machine payout, deviation and band. Per machine: round bet/won, projected cumulative bet/won, payout, retention, deviation, band, target band, distance to target band, warm-up flag.
- Feasibility: outcomes keeping every participating machine in its target band, and in the acceptable band; `commonOutcomeSatisfiesAll`.
- Always includes `targetsAreGuarantees: false` and a disclaimer. Never contains a selected or winning number.
- `inputHash` (SHA-256 of the canonical input) supports audit and replay. Machine order doesn't matter.

## Edge-case diagnostics

| Code | When |
|---|---|
| `ZERO_BID_ROUND` | No bids; all outcomes identical |
| `NEW_MACHINE` | No history |
| `INSUFFICIENT_HISTORY` | In warm-up (rounds or volume short) |
| `LOW_VOLUME_MACHINE` / `HIGH_VOLUME_MACHINE` | < 1% / > 50% of network volume |
| `EQUAL_BIDS` | Same stake on all 10 numbers: every outcome pays 90% |
| `CONCENTRATED_BIDS` | ≥ 80% of a machine's round bet on one number |
| `LARGE_BID` | One stake ≥ 50% of the machine's prior cumulative bets |
| `ROUND_PAYOUT_ABOVE_100` | An outcome pays more than the round's total bids |
| `CUMULATIVE_PAYOUT_ABOVE_100` | Machine has paid out more than it took |
| `TARGET_NOT_MET` | Current cumulative outside its target band |
| `TARGET_UNREACHABLE_THIS_ROUND` | No outcome brings a participating machine into its band |
| `NO_COMMON_OUTCOME_PREFERRED` / `_ACCEPTABLE` | No single common number satisfies every machine |

## Endpoints (read-only)

| Path | Auth | Purpose |
|---|---|---|
| `GET /api/v1/reports/machines` | admin / operator (own) | Cumulative per machine, warm-up, band, network summary |
| `GET /api/v1/reports/machines/:id/periods?period=day\|week\|month&from&to` | admin / operator (own) | Period rows with opening/closing (carry-forward) |
| `GET /api/v1/reports/summary` | admin | All-machine analysis |
| `GET /api/v1/analysis/rounds/:id` | admin | Input snapshot + outcome analysis for a round |

## Checklist

- [x] 5.1 Cumulative bets, wins, retained, payout and retention; carry-forward; periods separate
- [x] 5.2 Warm-up on rounds and volume, per machine, permanent once done, configurable
- [x] 5.3 Pure deterministic projection of all 10 outcomes at 9×, no selection
- [x] 5.4 70/30 target, 65–75 and 60–80 bands, machine and network deviations, weighted and mean, no-common-outcome detection
- [x] 5.5 Edge-case diagnostics (table above)
- [x] 5.6 Reusable engine, reproducible snapshots with config version and hash, machine-keyed only
- [x] 5.7 Targeted checks (36/36), docs
- [ ] Commit (by user)

## Verification (2026-11-28)

36/36 passed (pure engine plus throwaway DB `gamezone_verify`, dropped afterwards):
- Formulas, including payout > 100%.
- 9× projection on winning and losing numbers; all 10 outcomes; no selected number in the output.
- Weighted vs mean network figures; deviation in percentage points; 70/30 with `targetsAreGuarantees: false`; published rules say "NOT random" and "not guarantees".
- No-common-outcome and unreachable-target detection; feasible case.
- All edge-case codes, including the idle machine not blocking feasibility.
- Order-independent hash and output; invalid snapshot rejected.
- Warm-up needs both thresholds; completes on the right round; low-volume machine stays in warm-up; completion persists after a pool restart and raised thresholds.
- Daily, weekly (ISO) and monthly carry-forward across 31 Jan → 1 Feb → 2 Feb; period vs cumulative separation; network summary.
- Snapshot from `round_bid_totals` contains no player or wallet data and hashes identically across pools.

REST report endpoints were type-checked, not called over HTTP.
