# Sprint 11: production readiness

Status: implemented on `onlinegame` with essential checks only. Not committed. Deployment guide: `docs/production-deployment.md`. QA: `docs/qa-checklist.md`.

## Changes

| Area | Change |
|---|---|
| Electron | Production CSP added through a Vite build plugin (`vite.config.ts`). Navigation and redirects are pinned to the bundled `index.html`. IPC goes through `secureHandle`, which accepts only the game window's main frame. Default session permissions are denied except clipboard write. `<webview>` is blocked. Uncaught errors are logged. Online builds refuse a plain-http backend except localhost. |
| Backend headers and limits | `src/http/security.ts` adds nosniff, frame DENY, no-referrer, COOP/CORP, Permissions-Policy, `no-store` + `default-src 'none'` on `/api`, and HSTS in production. Fixed-window rate limits per client IP: dashboard login, terminal activation, token, player login, license import, plus a global `/api` limit. The dashboard CSP is tightened. |
| Environment | `APP_ENV=production` refuses to start on: weak or placeholder JWT secret, insecure cookies, license enforcement off, missing signing key or https `PUBLIC_URL`, `SIM_DATABASE_URL` set, a dev/sim/test database name, or debug logging. Dev and sim refuse a database whose name contains "prod". `TRUST_PROXY` added. |
| Signing key | The private key must be a regular file, outside the repository, and `chmod 600`. It must still match the desktop public key (Sprint 9B check). |
| License enforcement | Besides the existing per-request check, connected terminals are now checked every 60 s, so an expired or revoked license drops its socket within a minute. |
| Recovery and logging | Unhandled rejections and exceptions trigger the graceful shutdown; the process manager restarts the server and the persisted rounds resume. A startup line is logged (no secrets). `Set-Cookie` is redacted. Per-request logs are off in production. |
| Runtime | Node 22 LTS: `.nvmrc` plus `engines` in both packages. Verified on 22.23.2. |
| Packaging | New `build:online`, `build:win:online` and `release:win:online` scripts. Online builds go to `release/online`. Source maps, server and docs are excluded. `publish: null`, `asInvoker`, and app data is kept on uninstall. |

## Dependency review (`npm audit`)

**Fixed:**

| Package | Severity | How |
|---|---|---|
| Electron 43.4 → 43.8.13 | high (preload cache poisoning, certificate mitigations) | `npm audit fix`, semver-compatible |
| axios, follow-redirects, shell-quote, js-yaml, undici, brace-expansion and others | various | transitive updates, same command |
| `@fastify/static` 8 → 11 | high (route-guard bypass) | one API change adapted (`res.header`) |

**Accepted for now**, because each needs a breaking upgrade that should be tested separately:

| Package | Severity | Why it's accepted for now | Recommendation |
|---|---|---|---|
| zod 3 | high (memory exhaustion validating oversized collections) | The 64 KB body limit and bounded schemas limit the exposure | Migrate to zod 4 as a separate change |
| vite 5 / esbuild | — | Dev server only; never shipped | — |
| react-router 6 | moderate (open redirect via `<Link>`, SSR) | Only internal hash routes; no SSR | — |
| electron-builder 24 (tar, app-builder-lib) | critical/high | Build-time only, processing trusted inputs | Upgrade to 26 with a full packaging test |

## Verified (essential)

- The production renderer build contains the CSP meta tag.
- On Node 22 the backend serves all security headers on `/api` and `/dashboard`.
- `/health/ready` returns 200.
- The 11th login attempt in a minute returns 429.
- Production env validation reports every bad setting.
- A dev config pointing at a "prod" database is refused.
- A key file at 644 or inside the repo is refused; 600 is accepted.
- All packages type-check.

## Pending verification

- Packaged Electron run: no CSP violations during play, IPC rejection, navigation blocks.
- Windows installer build and signing on Windows.
- nginx TLS/WSS end to end.
- Backup and restore drill.
- Full regression (see `docs/qa-checklist.md`) and the 30-day simulation.
