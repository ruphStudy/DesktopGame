# Release Checklist

- [ ] Bump version in `package.json`
- [ ] `npm run release:win` (production build + unsigned installer)
- [ ] Verify `release/` contains only `GameZone-Setup-<version>.exe` — no `tools/`, private keys, `.license` files, or source maps
- [ ] To sign: set `CSC_LINK` (path/URL to `.pfx`) and `CSC_KEY_PASSWORD` env vars before running the build — never commit the certificate or password
- [ ] Test installer on a real Windows machine (desktop shortcut, Start Menu entry, uninstall)
- [ ] Verify activation / license import (valid, expired, wrong-machine cases)
- [ ] Verify Spinner
- [ ] Verify Horse Racing
- [ ] Verify Lucky Card
- [ ] Archive the final installer
