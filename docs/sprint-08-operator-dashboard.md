# Sprint 8 — Machine Operator Dashboard & Reporting

Branch `onlinegame`. The dashboard is a **web app for operators and admins** (`server/dashboard/`, React + TypeScript + Vite) served by Fastify at **`/dashboard/`**. The game stays the Electron desktop app. All figures are **virtual points**, never money.

## Screens

| Screen | Features |
|---|---|
| Sign in | Email/password (existing `/auth/login`), httpOnly session cookie, session recovery (`/auth/me`), sign out; any 401 returns to sign-in |
| Overview | Assigned machines, online/offline (live), active players, shared round + server-synced countdown (live), today's bid/awarded/retained and payout/retention %, cumulative totals, awarded-vs-retained donut, 14-day bar chart |
| Machines | Own machines: name, machine ID, activation status, connectivity + last seen (live), warm-up progress (rounds + points), cumulative bid and payout |
| Machine detail | Stats, warm-up detail, cumulative-payout trend per round with 65–75 / 60–80 reference bands, round history (winning number, bid, awarded, retained, cumulative payout), rename, issue activation code (shown once, 24 h), revoke unused codes |
| Players | Search, status (active / inactive / PIN locked), server balance; create (code, name, PIN); edit name, reset PIN, unlock, activate/deactivate; transaction history; **Grant points** (two-step confirm, per-dialog idempotency key, duplicate shown as "already applied") |
| Reports | Today / Daily / Weekly / Monthly / Custom range (day, week or month grouping) / Cumulative; machine filter; opening → period → closing table (carry-forward); summary cards; donut (only when awarded and retained are both ≥ 0, otherwise an explanation); period and machine bar charts; cumulative payout % trend; period and machine-wise tables; CSV export (formula-injection safe) |
| Game rules | Published rules text, rule/settings versions, mode badge ("Strategy game — not random") |

- **Shared components for Sprint 9:** `Layout` (role-filtered sidebar, header, live indicator), `Card`, `StatCard`, `Modal`, `Field`, `Badge`, `Progress`, `AsyncBlock` (loading / empty / error with retry), `TotalsCells`, `Donut`, `BarChart`, `TrendChart`.
- **Display rules:** negative retained points and retention % are shown in red. Reference ranges are labelled "long-run goals, not guarantees".

## APIs (new or changed)

| Endpoint | Auth | Change |
|---|---|---|
| `GET /api/v1/dashboard/overview` | admin / operator (own) | **New**: machine counts, active players, current round + server time, today and cumulative totals |
| `GET /api/v1/reports/periods?bucket=day\|week\|month&from&to[&machineId]` | admin / operator (own) | **New**: opening, period and closing per bucket, per machine and combined; opening carries forward across idle days |
| `GET /api/v1/machines/:id/rounds?limit=` | admin / operator (own) | **New**: machine round history from the ledger |
| `GET /api/v1/players/:id/transactions?limit=` | admin / operator (own) | **New**: balance and transaction history |
| `GET /api/v1/players?q=` | admin / operator (own) | **Changed**: optional search |
| `PATCH /api/v1/machines/:id` | admin; operator (own, name only) | **Changed**: operators may rename their own machines; reassigning stays admin-only (403) |
| `POST` / `DELETE /api/v1/machines/:id/activation-code` | admin; operator (own) | **Changed**: operators can issue and revoke codes for their own machines; registering and revoking machines stays admin-only |
| `GET /dashboard`, `/dashboard/*` | public static | **New**: `@fastify/static` serving `server/dashboard/dist`; CSP `default-src 'self'`, `frame-ancestors 'none'`, nosniff; `/dashboard` redirects to `/dashboard/` |

Unchanged and reused: `/auth/*`, `/machines`, `/players` (create, patch, grants), `/reports/machines`, `/spinner/rules`, and the `/dashboard` Socket.IO namespace (`machine:status`, `round:state`).

There is no endpoint that sets a balance directly. Balances change only through wallet transactions (grant, bid, win, refund).

## Running it

```bash
cd server
npm run dashboard:build   # installs and builds server/dashboard → dist
npm run dev               # serves http://127.0.0.1:4000/dashboard/
```

Dashboard development with hot reload: `npm run dashboard:dev` → http://127.0.0.1:5174/dashboard/ (proxies `/api` and `/socket.io` to :4000).

First login: create users with `npm run admin:create -- --email …` (admin), then `POST /api/v1/operators` and `POST /api/v1/dashboard-users` (role OPERATOR) as admin. Admin UI for this arrives in Sprint 9.

## Verification (2026-11-28, throwaway DB, 30 s rounds, 2 operators, live terminal)

33/33 checks passed:
- Operator machine operations: issue a code for an own machine (the other operator's machine → 404); rename own; reassign → 403; rename another's → 404; register/revoke → 403.
- Players: grant idempotent; no direct balance modification; search; scoped list; scoped transactions (other operator's → 404); grant to other operator's player → 404; deactivate/activate.
- After 2 live rounds:
  - **Overview:** 2 machines, 1 online, 1 offline, 1 active player; today bid 1,100 / awarded 990 / retained 110 / 90%; isolated from the other operator.
  - **Reports:** day report opening 0 → period 1,100 → closing 1,100; weekly and monthly buckets; a future range carries 1,100 forward with empty periods; machine filter; another operator's machine filter → 404; the other operator sees no data; invalid range → 400.
  - **Cumulative and history:** cumulative with warm-up; round history and its isolation; admin-only summary → 403; unauthenticated → 401.
- Static dashboard served with CSP.
- Live socket: round state; machine online and offline events; no events for the other operator's machines.
- Browser check (built-in browser at `/dashboard/`): sign-in, Overview (cards, live countdown, donut, 14-day bars), Reports (carry-forward table, charts), Machines (status, connectivity, warm-up), Players (balance, actions) rendered with real data.

Typecheck: server and dashboard clean; dashboard production build passes.

## Checklist

- [x] 8.1 Dashboard app, Fastify `/dashboard/`, responsive layout, shared components
- [x] 8.2 Login, logout, session recovery, protected routes, operator restrictions (backend + UI)
- [x] 8.3 Overview metrics, round and countdown, today and cumulative percentages
- [x] 8.4 Own machines, details, round history, warm-up, rename and activation codes
- [x] 8.5 Players: search, create, edit, activate/deactivate, balance, history, confirmed idempotent grants, no direct balance edits
- [x] 8.6 Today/daily/weekly/monthly/custom/cumulative, machine-wise and combined, opening/period/closing, virtual-points labelling
- [x] 8.7 Cards, donut (when valid), bar and trend charts, negative retention, filters, CSV, loading/empty/error states, real data
- [x] 8.8 Live socket updates, HTTP and isolation checks, docs
- [ ] Commit (by user)

## Open items carried forward

| Item | From | Status |
|---|---|---|
| Visual QA of the Online Spinner in the Electron window (layout, animation, overlays) | Sprint 7 | **Pending**: needs a manual run (`VITE_GAME_MODE=online npm run dev`) |
| Content-Security-Policy for the Electron renderer (online mode: `connect-src` limited to the backend URL) | Sprint 1 §6.6 / Sprint 7 | **Pending**: to be added with packaging; the dashboard already sends a CSP |
| Admin creating players needs an operator picker in the UI | Sprint 8 | Sprint 9 (admin dashboard) |
| Operator-user management, machine registration/revocation and config/rules publishing UI | Sprint 8 | Sprint 9 |
