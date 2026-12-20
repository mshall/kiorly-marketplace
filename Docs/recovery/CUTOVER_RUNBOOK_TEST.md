# Brand cutover runbook (TEST only)

Scope: the kx-test environment. Production and Huawei are not covered. Nothing here has been run; every step needs the infra owner.
Workflow: `.github/workflows/cutover-brand-test.yml` (manual `workflow_dispatch`, requires typing `CUTOVER-TEST`).

## Before the run (owner actions, outside this repo)
1. Build and push the image from this branch (the normal `deploy-kx-test` build) and note the tag.
2. Create a task definition revision with the new environment names: `KIORLY_ENV` (was the old `*_ENV`), `KIORLY_PAY_LINK_BASE_URL`, `KIORLYPAY_API_URL`, `KIORLYPAY_API_KEY`, `KIORLYPAY_WEBHOOK_SECRET`, `KX_SECRET_PASSPORT_KIORLY_PLATFORM_SERVICE` (secret reference points at the same stored secret; the value does not change), and every other `KIORLY_*` name that replaced a `KIOREX_*` name (see `git diff` of `apps/api/env/kx-test.env.template` and `.env.example`).
3. Re-register the Kiorly Pay webhook URL at the PSP as `/api/v1/pay/webhooks/kiorly_pay` (the old path is no longer served).
4. Rename the GitHub secrets whose names changed (`*_PROD_SMS_TWILIO` and similar) and the OIDC client ids / audience names the TEST web and ops builds use.
5. Database and role: they are renamed in place with SQL during the run window (nothing is replaced): `ALTER DATABASE kiorex_platform RENAME TO kiorly_platform;` (no connections allowed, so after step 1 of the workflow) and `ALTER ROLE kiorexapp RENAME TO kiorlyapp;`. The password of a renamed role is cleared by Postgres: for the RDS-managed master user, reset it through RDS, and update the secret the task reads.
   Then set `DATABASE_URL` in the new task definition to the new database and role names.
6. Take an RDS snapshot (the audit backup tables are in the database, but a snapshot covers the stored-value rewrites).

## Order (one workflow run)
1. Scale the API to zero and wait until stable.
2. `prisma migrate deploy`: flag key copies, psp backfill to the Kiorly value, ledger GUC function, stored-value backfills, agreement reference expand and contract. Each backfill is batched, idempotent and runs in one transaction; `lock_timeout` is 5 s, so a lock failure stops cleanly and the step can simply be re-run.
3. `node dist/ops/audit-rechain.cli.js`: verifies the old chain, backs up, re-chains. Exit code 0 is required. A re-run resumes or is a no-op.
4. Roll the new image with the new task definition and wait until stable.
5. Smoke: readiness URL (workflow), then as an operator: `GET /api/v1/admin/audit-integrity/verify` must report `ok: true`; one test payment intent on the simulated PSP; read one of the four renamed flags.

## Rollback
- Audit: `node dist/ops/audit-rechain.cli.js --restore` (restores rows and checkpoints byte for byte from the backup tables; verifies the old chain).
- Data: restore the RDS snapshot (the stored-value migrations are forward-only; the psp migration can be inverted with the inverse UPDATE, the ledger function with the old function text in the applied migration).
- Code: update the service back to the recorded previous task definition (printed by the workflow).

## Infra code prepared in this branch (not applied)
- `infra/tofu/live/staging/frankfurt/kiorly-platform` (directory renamed): module label `kiorly_platform` with a `moved` block, so `tofu plan` shows the move and no add or destroy. The state key, state bucket, KMS alias and the `product` value stay unchanged on purpose: changing them replaces or orphans resources (secrets `/<product>/<env>/...`, ECR repositories, log groups). Renaming those needs a planned secret and image copy by the infra owner.
- `modules/aws/database`: `ignore_changes = [db_name, username]`, because both are force-new attributes; the real rename is the SQL in step 5 above.
- `drift.yml` and `infra-plan.yml` pick the renamed directory for staging; the production directory is untouched.

## What this runbook does not do
Production, Huawei, DNS for new host names, the vendored `@kiorly/engines` and `@kiorly/contracts` packages, sibling products (Clinic, Pharmacy, Lab, Radiology, Dental), the PSP and Stripe accounts.

## Merge record
- PR #442 squash-merged as 66487577 on 20 Dec 2026. Its squash message carried the branch commits' skip-ci token, so no CI ran on that commit; this follow-up commit exists to run main CI (and the TEST deploy) on the merged rename. Cutover workflow remains manual-only and unrun.
