# Runbook (local)

```bash
# Postgres (workspace cluster, port 5433) — see ../CLAUDE.md
PATH=/Users/postgres/bin:$PATH pg_ctl -D ../.pgdata -l ../.pgdata/server.log -o "-p 5433" start

npm install                              # repo root (npm workspaces)
cp apps/api/.env.example apps/api/.env   # never commit .env; create the local role and database named in its `DATABASE_URL` (non-superuser; one-time setup SQL is in the comment at the END of `.env.example`) first
npm run db:deploy -w apps/api            # prisma migrate deploy
npm run db:seed   -w apps/api            # flag registry (all products) + dev product keys; NO providers, NO gate evidence
npm run dev                              # api :4000 + web + ops (concurrently)
npm run dev -w apps/api                  # api only
```

Quality gates: `npm run typecheck`, `npm run lint`, `npm test` (unit + integration against `kiorly_platform_test`; migrations applied automatically),
`npm run test:flag-off -w apps/api` (flag-OFF contract), `npm run openapi:export -w apps/api` (regenerates OpenAPI + `Docs/API.md`).

Local dependencies: Kiorly API `:3000` (marketplace client `kx_dev_client`), Passport dev IdP `:4400`. Tests use an in-process fake Kiorly and a local JWKS.

## Operations

- **Provider sync** every 5 min (`JOBS_ENABLED=true`); manual: `POST /admin/providers/sync?full=true`.
- **Outbox**: `GET /admin/outbox`, replay with `POST /admin/outbox/{id}/replay`. Lag > 2 min raises `lagAlert`.
- **Reconciliation**: `POST /admin/reconciliation/psp/run`, `/bookings/run`; results in `GET /admin/reconciliation/runs`.
- **Payouts** weekly (Sun 06:00 UTC) or `POST /admin/payouts/run` (idempotent).
- **Flags**: super admin toggles via `PUT /admin/flags/{key}/values`; money-path global/market OFF needs a second approver
  (`POST /admin/flags/requests/{id}/approve`) or `emergency:true` + 24 h review. Gate evidence is a human action (see NEEDS_HUMAN STOP flags).
- Sandbox payments: `PSP_MODE=sandbox-fake` serves `/api/v1/pay/fake-checkout/{paymentId}`.

## Mock providers, dev inbox and new modules (founder rule: everything third-party is mocked until the pre-launch pass)

- `MESSAGING_MODE=mock` (default; `log` = mock): all email/WhatsApp/SMS/push go to the `MessageLog` table. Simulate a patient: `curl -XPOST :4000/api/v1/dev/messaging/inbound -H 'content-type: application/json' -d '{"channel":"WHATSAPP","from":"+201000000001","text":"hi"}'` (the phone must belong to a Kiorly profile); read what was "sent": `GET /api/v1/dev/messaging/outbox?channel=WHATSAPP`; advance delivery states: `POST /dev/messaging/delivery-tick`, ops view `GET /admin/messaging/log`. Dev routes return 404 in production or when `MESSAGING_MODE=real`. A recipient ending in `0000` simulates a bounce.
- `market.eg.live`: `npm run db:seed -w apps/api` inserts a DEV-labelled gate row so Egypt works locally (`SEED_DEV_GATES=false` skips it). Real gate evidence is recorded by a human in the super admin.
- Launch-locked verticals stay `AWAITING_GATE` (403) locally unless you record gate evidence in the super admin; Kiorly Pharmacy (:3100) and Lab (:3200) are real services: register/inspect them at `GET/POST/PUT /api/v1/admin/partners` (dev rows seeded by `npm run db:seed -w apps/api`), start the stack with `e2e/scripts/up.sh`, and see workspace INTEGRATION.md "Vertical partners". Partner 401 on submit = wrong credentials: the order stays PAID (never auto-refunded); fix the registration and `POST /admin/pharmacy/orders/{id}/resubmit` (lab: `/admin/lab/bookings/{id}/resubmit`).
- Vault uploads use `STORAGE_LOCAL_DIR` (default `.data/vault`, git-ignored). Record-share HMAC secret: `KIORLY_RECORD_SHARE_HMAC_SECRET` (must equal Kiorly's). Rx QR secret: `RX_VERIFY_HMAC_SECRET` (eRx P0-4: outside local development, i.e. `KX_ENV` test/staging/pilot/prod/unknown or `NODE_ENV=production`, the API refuses to boot and the Rx routes answer 503 `RX_VERIFY_NOT_CONFIGURED` unless it is a real secret of at least 32 characters; no override flag). Tokens are `kxrx2.*`: expire (`RX_TOKEN_TTL_HOURS` 72, `RX_ORDER_TOKEN_TTL_HOURS` 168, capped at the prescription validity), carry a purpose (patient QR or order) and optional pharmacy binding (`RX_ORDER_TOKEN_BIND_PHARMACY`, off until the Pharmacy sends `p=<pharmacyId>`), and are revocable (`POST /me/vault/{id}/rx-token/revoke`; an amended prescription revokes by itself). Legacy `kxrx1.*` verify until signedAt + `RX_LEGACY_TOKEN_DAYS` (30; 0 = off). Public `GET /rx/verify` is throttled (`RX_VERIFY_RATE_IP_PER_MIN` 30, `RX_VERIFY_RATE_TOKEN_PER_MIN` 20, `RX_VERIFY_RATE_FAIL_PER_IP_10MIN` 15 -> 429 `RATE_LIMITED`), answers a uniform UNKNOWN for anything not validly signed, and writes a PHI-free `AuditLog` row (`rx.verify`, outcome and keyed IP hash only). Existing test/pilot secrets shorter than 32 characters must be rotated before the next deploy.
- Background jobs (`JOBS_ENABLED=true`): waitlist scan 60 s, mock delivery tick 5 s (plus the existing outbox/engagement/booking jobs).
- OpenAPI: `npm run openapi:export -w apps/api` regenerates `openapi/kiorly-api.v1.openapi.json` (typed responses) and `Docs/API.md`; `test/openapi-contract.int.spec.ts` validates live responses against the committed file, so commit both together.
- Waitlist (KXM-BK-12): `POST /waitlist` for a doctor that already has open slots in the requested window returns `409 SLOTS_AVAILABLE {nextSlots, openSlotCount}` (book directly); the waitlist is only for full schedules. Autofill only offers slots freed AFTER joining and never books: accept is always the patient's own call.
- Guards: `src/no-tax-authority.unit.spec.ts` (no tax-authority reporting), `src/module-boundaries.unit.spec.ts`.



## Home visits / Nurse (Rev 2.3)

- Apply migrations to dev and test DBs: `DATABASE_URL=postgresql://kiorly_marketplace_owner:<local password>@127.0.0.1:5433/kiorly_marketplace?schema=public npx prisma7 migrate deploy` (and `..._test`). Migration `20261120040000_home_visits_rev23` is additive (the pg_trgm index is untouched).
- Re-seed flags: `npm run db:seed -w apps/api` (registers the 15 keys; adds `DEV-ONLY-NOT-A-REAL-GATE:GHV1/GHV2/GPR1` dev evidence only, never GKN1/GKN2). Then `POST /admin/providers/sync?full=true` to pick up profession/coverage from Kiorly.
- Modes: `MAPS_MODE=mock`, `SAFETY_DELIVERY_MODE=mock`, `MESSAGING_MODE=mock`; tuning: `HOME_DEPOSIT_DEFAULT_MINOR`, `ADDRESS_MASK_HOURS=24`, `SAFETY_ACK_ESCALATE_MINUTES=10`, `HOME_COMPLAINT_SLA_MINUTES=60`, `FAMILY_SHARE_MAX=3`, `HOME_GATE_MIN_PROVIDERS=50`.
- Safety alert not delivered / unacknowledged: console `GET /admin/safety/alerts` (`needsEscalation`, `slo.breached`), `POST /admin/safety/sweep` retries delivery and auto-escalates; escalate manually with `POST /admin/safety/alerts/{id}/escalate`.
- Deposit held for review: `GET /admin/payments/held-for-review`, decide with `/admin/payments/{paymentId}/review/release|refund` (reason required). Nothing moves a held deposit automatically; payouts and nightly reconciliation skip it.
- Address masking sweep runs every 15 min with jobs enabled; lazily masked on read regardless.

## Backup and restore drill (V4.3 section 96)

`node scripts/dr-drill.mjs [rows]` builds a throwaway local database with synthetic rows, takes a `pg_dump`, drops the database, restores it and compares a row count and content hash for every table. It refuses a non-local database.

Measured 10 Dec 2026 on a developer laptop (PostgreSQL 17, 200,000 synthetic audit rows, 321 tables): backup 0.6 s, restore 3.4 s, no table differed from the backup, all 1,000 rows written after the backup were lost. These are laptop figures, not a recovery objective. Point-in-time recovery, managed snapshots, queue, disk and network failures in the deployed environment are not covered by this drill and remain unmeasured.
