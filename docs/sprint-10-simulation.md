# Sprint 10: multi-machine simulation and stress testing

Status: implemented on `onlinegame` and smoke-checked only (short runs). **The full 30-day run hasn't been executed yet.** That is deferred to the testing session.

## What it does

The simulator calls the production code paths directly:
- Bids: `bids/service.placeBid` (wallet debit, limits, idempotency).
- Results and settlement: `rounds/settlement.createSettlementResolution().resolve`. This covers the result engine, the 9× credits, the machine ledger, daily totals and warm-up.

The simulator itself only plays the scheduler's role, using a simulated clock. Simulated time sets the accounting day and machine behaviour.

**Not changed:** results, rules, payout config, the 9× reward and licensing. Licensing is enforced in the terminal transport layer, which the simulator doesn't use. Production enforcement is untouched.

## Commands (run from `server/`, with `SIM_DATABASE_URL` set)

Start a new run (this wipes the simulation database):
```bash
npm run sim:run -- --machines 20 --days 30 --scenario mixed --seed demo1 --reset
```
Continue an interrupted run (for example after a crash or restart):
```bash
npm run sim:run -- --resume
```
Show progress:
```bash
npm run sim:status
```
Run the consistency checks and audit replay:
```bash
npm run sim:check
```
Regenerate the CSV/JSON reports:
```bash
npm run sim:report -- --out sim-output/demo1
```

| Option | Default | Meaning |
|---|---|---|
| `--machines` | 20 | 10 / 20 / 50 / 100 presets (any number from 1 to 100) |
| `--days` | 30 | Simulated days |
| `--round-seconds` | active config (900) | Simulated round interval. It changes the simulated clock only, not the game rules. |
| `--scenario` | mixed | `mixed`, `concentrated`, `equal`, `inactive`, `new-machines`, `large-bids`, `reconnects`, `restarts` |
| `--seed` | random | Makes the run reproducible: bids, IDs and round seeds come from it. Same seed means the same results. |
| `--players` | 3 | Players per machine. One player sits at a terminal at a time, and seats rotate about every hour. |
| `--balance` | 20000 | Starting virtual points. Low wallets get top-ups, which are recorded as `GRANT`. |
| `--start-date` | 2026-01-01 | Simulated day 0 |
| `--concurrency` | 8 | Number of machines whose bids are placed in parallel |
| `--max-rounds` | — | Stop early (for smoke runs) |
| `--out` | `sim-output/<runId>` | Report folder (git-ignored) |
| `--no-checks` | — | Skip the checks after the run |

**Scenarios.** `mixed` assigns a different profile to each machine:
- `casual`, `spread`, `concentrated` (one "hot" number per day), `equal` (the same stake on all 10 numbers)
- `large` (bids up to the per-number limit)
- `inactive` (idle about 35% of days)
- `dormant` (registered but never bids)
- new machines that join mid-run

The other scenarios push one behaviour across most machines. `reconnects` re-sends 8% of bids with the same request ID; each re-send must come back as a duplicate with no second debit. `restarts` makes 5% of first settlement attempts crash and roll back; nothing may persist from the crash, and the retry must produce the same number.

## Checks (`sim:check`, also run after every `sim:run`)

| Area | Checks |
|---|---|
| Wallet | Balance equals the sum of its transactions. The running balance chain is intact. |
| Bids | Every bid is debited exactly once. WON = 9× credit, exactly once. LOST gets no credit. WON exactly matches bids on the winning number. No bids are left ACTIVE. |
| Settlement | Round totals match the bids and credits. Every settled round has a matching result. |
| Ledger | Matches bids per machine and round. The cumulative chain is intact. Accounts equal the ledger. Daily totals equal the ledger. Each day opens at the previous closing (carry-forward across days and months). The account day matches the simulated day. |
| Conservation | Grants + refunds = balances + machine retention + open/cancelled bids. |
| Audit replay | For every round: the production engine recomputes the result from the revealed seed and stored input; the seed commitment, the input hash, and the input's cumulative totals against the ledger all match. |

`sim:check` exits with code 2 if any check finds a violation.

## Reports (`sim-output/<runId>/`)

- `summary.json`, containing:
  - the run config and execution stats;
  - network totals;
  - the cumulative payout distribution per machine (all machines, warmed-up only, by profile): mean, sd, percentiles and a histogram;
  - band counts and deviation from the 70% target (signed, absolute, RMS, and distance outside the bands);
  - the daily distribution per machine-day and the per-round distribution;
  - target feasibility: rounds with no common outcome in the preferred band, rounds with no outcome keeping every machine acceptable, and how often the chosen outcome kept everyone in band;
  - machines that never reach the preferred band;
  - diagnostic counts and check results.
- `machines_cumulative.csv`, `machines_daily.csv`, `machines_weekly.csv`, `machines_monthly.csv`
- `network_daily.csv` (convergence curve)
- `rounds.csv`
- `machine_round_audit.csv`: one row per registered machine per round, idle machines included. Each row has the bids on numbers 1–10, the winning number, the bid and awarded totals, opening and closing cumulative totals with payout %, warm-up before and after, and diagnostics. It is built from stored settlement data. Regenerate it without re-running with `npm run sim:audit`.

All figures are observed results. Targets and bands are references, not guarantees.

## Production-access prevention

- The simulator refuses to run when `APP_ENV=production`.
- It uses only `SIM_DATABASE_URL`, which must contain "sim" and differ from `DATABASE_URL`.
- The database it connects to must report the same name.
- It refuses any database that holds non-simulation machines (codes not starting with `5151`), dashboard users or licenses.
- `--reset` truncates simulation data only and keeps config and rule versions. A custom engine published with `npm run config:engine -- <engine> --sim` therefore survives a reset.

## Smoke checks done

- 10 machines × 48 rounds for `mixed`, `restarts` and `reconnects`: 19/19 checks passed each time. That included 73 re-sends with 0 mismatches and 5 crash-retries with 0 mismatches.
- The same seed produced identical results.
- A run interrupted at round 20 and resumed was identical to the uninterrupted run.
- The guard refused the live DB name, a non-sim name, `APP_ENV=production` and foreign data.
- The throwaway database was dropped afterwards.

Throughput was about 48 rounds per second for 10 machines at low load. The 30-day estimates (unmeasured) are about 1 minute for 10 machines and roughly 10–30 minutes for 100 machines.
