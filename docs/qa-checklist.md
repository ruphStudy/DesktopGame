# Consolidated QA checklist (Sprints 1–11, including 9A/9B)

Use this checklist in the dedicated regression session. Mark each item Pass, Fail or N/A, and record the build, commit and date. Virtual points only.

**Environments:**
- A dev DB.
- A throwaway `*_verify` DB for destructive checks.
- A `*_sim` DB for simulations.
- Never use production data.

## A. Offline desktop (must be unchanged)
- [ ] Offline build (`npm run dev` / `release:win`) starts in this order: license screen → Home → game selection.
- [ ] License import cases:
  - [ ] valid
  - [ ] expired
  - [ ] wrong machine
  - [ ] tampered signature
  - [ ] clock rollback
- [ ] Spinner, Horse Race and Lucky Card play exactly as before, with local history and settings.
- [ ] The machine ID shown matches the machine ID used in licenses (both hyphenated and plain forms).

## B. Backend foundation & auth (S2–S3)
- [ ] `npm run migrate` applies 001–005 on an empty DB. Running it again is a no-op.
- [ ] The server refuses to start while migrations are pending.
- [ ] `/health` returns 200. `/health/ready` returns 503 when the DB is down or migrations are pending.
- [ ] Dashboard login:
  - [ ] wrong password triggers lockout
  - [ ] 8 h absolute / 30 min idle session limits
  - [ ] logout revokes the session
- [ ] Terminal activation:
  - [ ] a code is single-use and expires after 24 h
  - [ ] 15 min token renewal
  - [ ] revoking a machine drops its sockets and refuses its tokens
- [ ] Player login: code + PIN, lockout after 5 failures, idle timeout, one session per player and per terminal.

## C. Rounds, bids, results, settlement (S4–S6)
- [ ] One shared round runs through OPEN (900 s) → LOCKED → RESOLVING → SPINNING → SETTLED. A restart resumes the same timeline.
- [ ] Bids:
  - [ ] numbers 1–10 only
  - [ ] limits enforced
  - [ ] insufficient balance rejected
  - [ ] idempotent request IDs (a re-send gets the same answer)
  - [ ] cancel/clear refunds exactly once
- [ ] The seed commitment is published at open and the seed is revealed after SETTLED. `/rounds/:id/verification` recomputes the result.
- [ ] A WIN credits exactly **9×** the stake. LOST credits nothing. There is no manual result override endpoint.
- [ ] `TARGET_BALANCED_V1` is the default and its published rules text matches. `UNIFORM_RANDOM_V1` is selectable via a config version.
- [ ] Warm-up completes once at 300 rounds AND 10,000 points and never restarts.

## D. Accounting & reports (S1, S5, S8)
- [ ] Machine ledger, cumulative accounts and daily totals agree. Totals carry forward across days, weeks and months.
- [ ] Daily, weekly and monthly reports, plus CSV export, are correct for each operator's scope. Operators never see another operator's data.
- [ ] Wallets are player-keyed and separate from machine accounting. Grants confirm with an idempotency key.

## E. Desktop online integration (S7)
- [ ] The online build swaps in only `/games/spinner` and `/settings`. Other games stay offline.
- [ ] The countdown follows server time. The spin animates to the server's number. Reconnect resyncs bids and balance.
- [ ] The disconnect overlay appears and blocks bidding. Messages appear for TERMINAL_DISABLED and LICENSE_INVALID.
- [ ] The terminal secret is never visible to the renderer. Changing the backend URL wipes the credentials.

## F. Operator dashboard (S8, S9A)
- [ ] Overview, Machines, Players, Reports, Licenses and Rules pages, with live machine status.
- [ ] Inside Electron (Home → Operator Dashboard):
  - [ ] a separate session
  - [ ] admin accounts are refused
  - [ ] Back to Home works
  - [ ] navigation outside `/dashboard/` is blocked
  - [ ] only `.license` files can be downloaded
- [ ] An operator gets 403 on every admin API.

## G. Admin portal (S9)
- [ ] Operators and staff, Configuration (publish a new version, with the multiplier and number range locked), Round history, Audit log and System health pages.
- [ ] Config changes apply from the next round. History is kept. Every change is audited.

## H. Licensing (S9B)
- [ ] Register machine + license, and download it. The file verifies in the offline app.
- [ ] One operator can own several machines, each with its own license. A machine owned by another operator is refused.
- [ ] Renewal: immediate after expiry or revoke, otherwise it chains from the current expiry. The terminal picks it up automatically (Settings → Check license, or the license screen).
- [ ] Revoke: the terminal is refused within 60 s (socket sweep) and immediately on REST. Revocation is permanent.
- [ ] Expired, missing or reassigned-operator licenses return LICENSE_INVALID with the right reason.
- [ ] License-based first activation works. Re-activation needs an activation code.
- [ ] Legacy import: GameLicence and generator files (idempotent; tampered files rejected). `licenses:import-legacy` dry run, then `--apply`, then a re-run.
- [ ] Production signing key: issue a license with the real key and import it in the released offline app.

## I. Simulation (S10)
- [ ] `sim:run` for 10, 20, 50 and 100 machines, each scenario, 30 days. Record run time (target: within 2–3 h).
- [ ] `sim:check` all pass. The same seed reproduces results. `--resume` after a kill gives the same results.
- [ ] Reports exported. The statistics are reviewed as observed results, with nothing tuned.
- [ ] Guards refuse:
  - [ ] the live DB
  - [ ] a database name without "sim"
  - [ ] `APP_ENV=production`
  - [ ] a database holding foreign data

## J. Production readiness (S11)
- [ ] Production env validation rejects:
  - [ ] a weak JWT secret
  - [ ] `COOKIE_SECURE=false`
  - [ ] license enforcement off
  - [ ] a missing signing key or `PUBLIC_URL`
  - [ ] `SIM_DATABASE_URL` set
  - [ ] a sim/dev database name
- [ ] Signing key rejected when group/world readable or inside the repo.
- [ ] Security headers on `/api` and `/dashboard`. HSTS in production. Rate limits return 429 with Retry-After: login 10/min, activation 10/min, token 30/min, player login 30/min, global 1200/min.
- [ ] Packaged Electron:
  - [ ] CSP meta tag present
  - [ ] no console CSP violations during full play
  - [ ] DevTools blocked
  - [ ] external navigation, webviews and popups blocked
  - [ ] IPC from the dashboard window rejected
  - [ ] plain `http://` backend refused (except localhost)
- [ ] Windows installer: install, shortcuts, upgrade over the previous version, uninstall keeps license data. Signed build verified.
- [ ] Backup → restore into a new DB → `/health/ready` 200 → spot-check reports. Migration on a restored copy.
- [ ] nginx TLS + WSS: terminals connect over `wss://`, survive a proxy reload, and reconnect after a backend restart.
- [ ] Graceful shutdown (SIGTERM) mid-round. The round resumes and settles once.
