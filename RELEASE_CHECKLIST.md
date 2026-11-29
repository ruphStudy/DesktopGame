# Release Checklist

- [ ] Bump version in `package.json`
- [ ] Node 22 LTS (`nvm use 22`), clean `npm ci`
- [ ] `npm run release:win` (offline installer → `release/`) and/or `npm run release:win:online` (online terminal installer → `release/online/`)
- [ ] Verify `release/` contains only `GameZone-Setup-<version>.exe` — no `tools/`, private keys, `.license` files, or source maps
- [ ] To sign: set `CSC_LINK` (path/URL to `.pfx`) and `CSC_KEY_PASSWORD` env vars before running the build — never commit the certificate or password
- [ ] Test installer on a real Windows machine (desktop shortcut, Start Menu entry, uninstall)
- [ ] Verify activation / license import (valid, expired, wrong-machine cases)
- [ ] Verify Spinner
- [ ] Verify Horse Racing
- [ ] Verify Lucky Card
- [ ] Archive the final installer
- [ ] Online build: CSP meta present in `dist/index.html`; backend address is `https://`; run the online section of `docs/qa-checklist.md`
