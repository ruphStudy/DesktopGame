# Sprint 9B — Unified License Service Integration

Status: implemented on `onlinegame`; not committed.
The source repository (`ruphStudy/GameLicence@main`) was cloned read-only into a temporary folder outside DesktopGame and was not modified.

## 1. What GameLicence was

The old license service had three parts:

- **Backend:** Express + Mongoose, with one `Order` model: machineId, plan, amount, status `PENDING|PAID|LICENSE_ISSUED|FAILED`, Razorpay IDs, and the license file stored inline. It exposed Razorpay order creation and verification, plus `GET /licenses/download/:orderId`.
- **Frontend:** a single page. The user entered a machine ID, picked a plan, paid with Razorpay, then downloaded the license.
- **Signing:** RSA-SHA256 (PKCS#1 v1.5) over `canonicalize()`, which covers `customerId, expiresAt, games(sorted), issuedAt, licenseId, machineId, plan`. The signature is base64. `customerId` was the Razorpay payment ID. Licenses lasted one calendar month (clamped).

Desktop and generator compatibility: `electron/license/licenseService.ts` and `tools/license-generator/canonical.js` use the identical canonical string. Both verify with the embedded public key.

## 2. What replaced it

| Concern | Now |
|---|---|
| Runtime | `server/` Fastify. No Express, no Mongo driver, no MongoDB at runtime. |
| Storage | PostgreSQL migration `005_licenses.sql`: `licenses` (one row per signed license, so a machine's history is its rows), `legacy_license_orders` (read-only Mongo order history), `operators.license_customer_id`. |
| Signing | `server/src/licensing/signing.ts`: same canonical string and algorithm. The key comes from `LICENSE_PRIVATE_KEY_PATH` (a file outside the repo). The server refuses to start if that private key doesn't match the public key the desktops use. Without the key, issuing is disabled; verifying and importing still work. |
| UI | Admin portal **Licenses** page, also visible read-only to operators with download. It reuses the GameLicence flow (machine ID + plan → signed file download; same blob download), plus renew, revoke, history, legacy import and a legacy-orders view. |
| Payments | Razorpay checkout is **not ported**, because real-money sales need a separate decision. Legacy payment orders are kept as history. |

**Integrity guarantees:**
- Signed columns are immutable (enforced by a trigger).
- Revocation is permanent.
- Licenses cannot be deleted.
- Legacy orders are append-only.
- The exact `.license` text is stored and served byte for byte.

## 3. Unified registration

**Register machine + license** (admin): one step creates the machine for an operator if it doesn't exist yet, then issues its license.

- One operator can own many machines, and each machine needs its own license.
- A machine that belongs to another operator is refused.
- Registering a machine (from either path) links any previously imported legacy licenses for that machine ID to the machine and its operator.

## 4. License compatibility

- **Format:** the file format is the GameLicence layout plus one extra unsigned field, `operatorId`. Desktops ignore unknown fields, so `electron/license/**` needed no changes.
- **Signed IDs:** the `licenseId` was already signed. New licenses also sign `customerId = "OP-<operatorId>"`, which ties the license to its operator.
- **Legacy files:** files from GameLicence (payment-ID customers) and from the offline generator stay valid as they are. Import verifies the signature and keeps the file unchanged.
- **Server-side enforcement:** operator ownership is checked against the license row, so legacy licenses work once their machine is registered.

## 5. Desktop ↔ server

**Enforcement:**
- With `LICENSE_ENFORCEMENT=required` (the default; simulation defaults to `off`), every terminal-authenticated REST call and socket checks for a current license. A current license is linked to the machine, belongs to the machine's current operator, is not revoked, and satisfies `valid_from ≤ now < expires_at`.
- A failure returns `403 LICENSE_INVALID` with a `reason` of `NONE`, `EXPIRED`, `REVOKED`, `OPERATOR_MISMATCH` or `NOT_YET_VALID`.
- Revoking a license disconnects the terminal's sockets right away.

**Activation:**
- `POST /terminals/activate-license` replaces the manual activation code for **first-time** activation. The terminal sends its installed, locally verified license.
- The server checks the signature, machine ID, registration and validity.
- Each license can activate once, and only a `PENDING` machine. Re-provisioning still requires an activation code, so a copied license file can't take over an active terminal.

**Renewal:**
- `GET /terminals/license` works while the license is invalid. The main process installs a newer license through the existing offline importer, which runs the full local check. This happens automatically on online start, from Settings → Check license, from the activation screen, and from the license screen (**Get Renewed License from Game Server**).

**Flow and dashboards:**
- The startup flow is unchanged: license verification → Home → game selection.
- The Operator Dashboard is still an Electron in-app window (Sprint 9A). It can now save `.license` downloads and nothing else.
- The admin portal is web-only.

## 6. Legacy data migration

Export the orders from the legacy database:

```bash
mongoexport --uri "$MONGODB_URI" --collection orders --jsonArray --out orders.json
```

Preview the import (dry run, writes nothing):

```bash
npm run licenses:import-legacy -- --orders orders.json
```

Apply it:

```bash
npm run licenses:import-legacy -- --orders orders.json --apply
```

You can add `--files <dir>` to import `.license` files from a folder.

- **No MongoDB driver:** the tool reads exported files only.
- **Dry run by default:** everything runs in one transaction that is rolled back unless `--apply` is given.
- **Repeatable:** orders are keyed by `_id` and licenses by `licenseId` + signature. Running it again reports `already_present`.
- **Invalid signatures** are reported and never stored.
- The legacy repository and its data are left untouched.

## 7. Verification (throwaway DB `gamezone_verify`, throwaway test RSA key, both removed)

38 of 38 HTTP checks passed:
- registration of two machines for one operator, and refusal of a machine owned by another operator;
- the desktop verifier (verbatim logic) accepts issued and renewed files and rejects a tampered one;
- the signed machine ID and operator association;
- operator scoping and admin-only actions;
- activation with a license (wrong machine, tampered file and reuse are all refused);
- revocation, renewal (immediate after a revoke, otherwise chained and scheduled) and history;
- reassigning a machine causes `OPERATOR_MISMATCH`, and a new license restores access;
- a legacy GameLicence license imports idempotently, links on registration, is served byte-identical and activates a terminal;
- expired licenses are refused, and a machine with no license gets `NONE`.

Also checked:
- The migration CLI: dry run writes nothing; apply imports 2 orders and 1 license; a second apply finds everything already present.
- Database triggers block changes to signed fields, deletes, un-revoking and changes to legacy orders.
- A mismatched signing key is refused at startup.
- All packages (server, dashboard, renderer, Electron) type-check.

## 8. Open items

- Configure `LICENSE_PRIVATE_KEY_PATH` with the existing GameLicence key. It was not available locally, so issuing licenses with the production key is untested.
- Whether to bring back paid self-service checkout (Razorpay).
- Earlier sprint verification scripts need `LICENSE_ENFORCEMENT=off` or licensed machines.
- Electron UI paths (license activation button, renewal sync, `.license` save from the dashboard window) are type-checked but haven't been run by hand.
