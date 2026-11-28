# Sprint 9 — Central Admin Dashboard

Status: **implemented, type-checked and built; runtime verification pending.**

## Added
- **Admin APIs** (`server/src/api/adminRoutes.ts`, ADMIN only): `GET /admin/operators` (with counts), `PATCH /operators/:id`, `GET /dashboard-users`, `POST /dashboard-users/:id/password`, `GET`/`POST /config` (changes apply from the next round; 9× and 1–10 stay fixed), `GET /rounds`, `GET /rounds/:id`, `GET /audit`, `GET /admin/health`.
- **Changed APIs:**
  - Admins can filter `GET /players`, `GET /reports/periods` and `GET /reports/machines` by `operatorId`; operators are always held to their own scope.
  - An admin can't deactivate their own account.
- **Dashboard (admin only):**
  - New pages: Operators & staff, Configuration (diff, then confirm, then publish; settings and rules version history), Round history (detail, published costs, verification), Audit log (filters, before/after), System health (10 s refresh plus live updates).
  - Machines: register, reassign, revoke.
  - Players: operator filter and operator picker on create.
  - Reports: operator filter.
  - Network overview: breakdown by operator.
- **Not offered anywhere:** manual result overrides, editing a balance, or editing rules text by hand (rules are generated from each config version).

## Pending
- Targeted HTTP checks of the new admin endpoints and their isolation from operators, plus a visual check in the browser.
- Carried over: Sprint 7 Electron visual QA, and a CSP for the Electron renderer.
