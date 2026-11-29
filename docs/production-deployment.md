# Game Zone: production deployment guide

This guide covers running Game Zone in production. It uses virtual points only and handles no money. Nothing here was deployed to a cloud.

## 1. Final architecture

```
Windows terminals (Electron "Game Zone", online build)
   │  HTTPS + WSS (Socket.IO /terminal)          Operators: Home → Operator Dashboard (in-app window)
   ▼
TLS reverse proxy (nginx/Caddy)  ── https://<PUBLIC_URL>
   │  http://127.0.0.1:4000
   ▼
Fastify backend (one Node 22 process)
   ├─ REST /api/v1/*           terminals, players, rounds, licenses, admin, reports
   ├─ Socket.IO /terminal, /dashboard
   ├─ /dashboard/              Admin portal + operator dashboard (static React build)
   ├─ Round scheduler          single leader (advisory lock); state is in the database
   └─ Result engine + settlement (TARGET_BALANCED_V1 default; 9× fixed)
   ▼
PostgreSQL 16 (one database) ── nightly pg_dump; separate *_sim database for simulations only
```

The design has four parts:
- one backend;
- one database;
- one web admin portal, served at `/dashboard/` and reachable only from a browser;
- one Electron app, which embeds the operator dashboard in a sandboxed window.

The offline games (Spinner, Horse Race, Lucky Card) and offline license verification work as before.

## 2. Environments (strictly separated)

| | development | simulation | production |
|---|---|---|---|
| `APP_ENV` | `development` | `simulation` (CLI only, the HTTP server refuses to start) | `production` |
| Database | `DATABASE_URL`, which must not contain "prod" in its name | `SIM_DATABASE_URL` only. The name must contain "sim", differ from the live DB, and hold no foreign data. | `DATABASE_URL`, which must not contain sim/test/verify/dev in its name. `SIM_DATABASE_URL` must be unset. |
| Licensing | enforced by default | off by default | always enforced (`off` is rejected) |
| Cookies | `COOKIE_SECURE=false` allowed | — | Secure only |
| Startup validation | basic | sim guards | all §4 rules. The process refuses to start if any rule fails. |

## 3. Runtime: Node.js 22 LTS

Use Node 22 LTS everywhere: `.nvmrc` = `22`, and `engines` is `>=22.12 <23`. Node 18 and 20 are end of life. Fastify 5 does not run on Node 18.

```bash
nvm install 22
```
```bash
nvm use 22
```

Electron ships its own runtime, and the build tooling runs on Node 22.

## 4. Backend configuration (`server/.env`, never committed)

| Variable | Production rule |
|---|---|
| `APP_ENV` | `production` |
| `HOST` / `PORT` | Use `127.0.0.1` / `4000`. Only the proxy is exposed. |
| `PUBLIC_URL` | Required. Must be `https://`, e.g. `https://games.example.com`. |
| `TRUST_PROXY` | The proxy address, e.g. `127.0.0.1`. This makes rate limits and logs see client IPs. |
| `DATABASE_URL` | A dedicated role with least privilege. Use `sslmode=require` if the DB is remote. |
| `TERMINAL_JWT_SECRET` | `openssl rand -hex 32` (64 hex characters). Rotating it forces every terminal to fetch a new token. |
| `COOKIE_SECURE` | `true`, or leave unset (defaults to true in production). |
| `LICENSE_PRIVATE_KEY_PATH` | Required. The existing GameLicence RSA key, outside the repo, `chmod 600`, owned by the service user. The server refuses a key that doesn't match the desktop public key. |
| `LICENSE_PUBLIC_KEY_PATH` | Must be unset. Production uses the key embedded in the desktop app. |
| `LICENSE_ENFORCEMENT` | `required`, or leave unset. |
| `ACCOUNTING_TZ` | The venue's IANA timezone. Set it once and never change it. |
| `LOG_LEVEL` | `info` or `warn`. `debug` and `trace` are rejected. |

**Signing key handling:**
- Keep one offline backup copy, for example in an encrypted password manager.
- Never copy the key into the repository, an installer, a ticket or chat.
- If the key is ever exposed:
  1. Generate a new key pair.
  2. Ship a desktop build with the new public key.
  3. Re-issue licenses.
  4. Revoke the old ones.

  Old licenses keep working offline until they expire. Server-side revocation blocks online play immediately.

## 5. Install and start (backend + admin portal)

Run these as the service user on the server.

Fetch the code:
```bash
git clone https://github.com/ruphStudy/DesktopGame.git && cd DesktopGame && git checkout onlinegame
```
Install server dependencies from the lockfile:
```bash
cd server && npm ci
```
Build the server:
```bash
npm run build
```
Build the admin portal and operator dashboard:
```bash
npm run dashboard:build
```
Apply migrations. Take a backup first (§8):
```bash
npm run migrate
```
Create the first admin. The password is read from stdin:
```bash
npm run admin:create -- --email admin@example.com
```
Start the server:
```bash
npm start
```

Use a process manager so the server restarts automatically. Example systemd unit (`/etc/systemd/system/gamezone.service`):

```ini
[Service]
User=gamezone
WorkingDirectory=/opt/DesktopGame/server
EnvironmentFile=/opt/DesktopGame/server/.env
ExecStart=/usr/bin/node dist/server/src/index.js
Restart=always
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=15
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/DesktopGame/server
```

**Graceful recovery:** on SIGTERM, or on an uncaught error, the server shuts down in this order:
1. Stop the scheduler.
2. Drop the sockets.
3. Finish in-flight HTTP requests.
4. Close the database pool.

Round state lives in PostgreSQL. After a restart the scheduler picks up the same timeline, and a round left in RESOLVING settles again with the same committed seed. Terminals reconnect, renew their token and resync their state.

## 6. HTTPS and Socket.IO behind nginx

```nginx
server {
  listen 443 ssl http2;
  server_name games.example.com;
  ssl_certificate     /etc/letsencrypt/live/games.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/games.example.com/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;

  client_max_body_size 64k;              # matches the backend body limit

  location /socket.io/ {                 # Socket.IO (websocket transport)
    proxy_pass http://127.0.0.1:4000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 75s;              # longer than the 10 s ping interval
  }
  location / {
    proxy_pass http://127.0.0.1:4000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
  }
}
server { listen 80; server_name games.example.com; return 301 https://$host$request_uri; }
```

- Point each terminal at the HTTPS address (Settings → Game server address, or `GAMEZONE_BACKEND_URL`). Packaged builds refuse plain `http://` except to localhost.
- Socket.IO uses its default path `/socket.io/` with the namespaces `/terminal` and `/dashboard`.
- The backend sends HSTS and security headers. Dashboard cookies are httpOnly, Secure and SameSite=Strict.
- Run exactly **one** backend instance. Rate limits and socket presence are kept in process memory. The scheduler is already leader-locked, so a standby is safe, but don't load-balance across instances.

## 7. Logging and monitoring

- **Logs:** JSON (pino) on stdout, collected by journald or your log shipper. Authorization headers, cookies, player-session headers and Set-Cookie are redacted. Production turns off per-request access logs; the proxy access log covers that. Warnings cover rate limits, license disconnects and settlement retries.
- **Liveness:** `GET /health` returns 200 while the process is up.
- **Readiness:** `GET /health/ready` returns 200 only when the database is reachable, no migrations are pending and an active config exists. Alert when it returns 503.
- **Also watch:** process restarts, RESOLVING rounds older than about 1 minute (`SELECT * FROM rounds WHERE phase='RESOLVING' AND resolves_at < now() - interval '1 minute'`), disk space and backup age.

## 8. PostgreSQL backup, restore and migrations

**Nightly backup.** Use a custom-format, consistent snapshot, and keep copies off-host:
```bash
pg_dump --format=custom --no-owner --file=/backups/gamezone_$(date +%F).dump "$DATABASE_URL"
```
Delete backups older than 30 days:
```bash
find /backups -name 'gamezone_*.dump' -mtime +30 -delete
```

**Restore.** Always restore into a NEW database first and check it before switching over.

1. Create the new database:
   ```bash
   createdb gamezone_restore_check
   ```
2. Restore the dump into it:
   ```bash
   pg_restore --no-owner --dbname=gamezone_restore_check /backups/gamezone_YYYY-MM-DD.dump
   ```
3. Check the restore. Run the server's checks against this database, or at minimum compare row counts and look at `schema_migrations`.
4. Switch over:
   1. Stop the service.
   2. Rename the databases (or repoint `DATABASE_URL`).
   3. Start the service.
   4. Confirm `/health/ready` returns 200.

Append-only tables (ledger, wallet transactions, audit, licenses) have triggers that block UPDATE and DELETE. `pg_restore` only inserts, so this is fine.

**Migration procedure:**
1. Take a backup (above).
2. Stop the service.
3. Run `npm run migrate`. Each file runs in its own transaction under an advisory lock.
4. Start the service.
5. Check `/health/ready`.

The server refuses to start while migrations are pending. Migrations only move forward. To roll back, restore the pre-migration backup.

Never point the simulator or test scripts at the production database. The guards in §2 enforce this.

## 9. Windows desktop packaging

On a build machine with Node 22, from the repo root, install dependencies from the lockfile:
```bash
npm ci
```
Then build either the offline installer (`release/`):
```bash
npm run release:win
```
or the online terminal installer (`release/online/`):
```bash
npm run release:win:online
```

- NSIS installer, x64, per-user, with a choice of install folder, a desktop and Start Menu shortcut, and app data kept on uninstall. Nothing is auto-published.
- **Code signing:** set `CSC_LINK` (the .pfx) and `CSC_KEY_PASSWORD` in the build environment only. Never commit them.
- The installer contains only `dist/` and `dist-electron/`. Tools, keys, `.license` files, source maps, server and docs are excluded.
- **Online build security:**
  - CSP meta tag: local scripts only, no frames, objects or forms.
  - Navigation is pinned to the bundled `index.html`.
  - IPC is accepted only from the game window's main frame.
  - No permissions except clipboard write; no webviews or popups.
  - DevTools are blocked.
  - The terminal secret is stored with safeStorage (DPAPI).
  - The operator dashboard runs in a separate sandboxed session and can save only `.license` files.

See `RELEASE_CHECKLIST.md` for the release steps.

## 10. Startup commands (development)

Start PostgreSQL 16, then:
```bash
nvm use 22
```
Start the backend and portal at http://localhost:4000/dashboard/:
```bash
cd server && npm ci && npm run migrate && npm run dashboard:build && npm run dev
```
Start the desktop app in online mode:
```bash
VITE_GAME_MODE=online npm run dev
```
Start the desktop app in offline mode (the default):
```bash
npm run dev
```
Run a simulation (sim DB only):
```bash
cd server && npm run sim:run -- --machines 20 --days 30 --reset
```
