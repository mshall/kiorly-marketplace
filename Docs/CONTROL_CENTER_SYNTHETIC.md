# Control Center synthetic qualification data

Status: **BUILT / FIXTURE_TESTED**. This dataset is not a hosted acceptance result and does not authorize loading shared kx-test or production.

The generator is `tools/synthetic`. Every organisation, workforce identity, subscription, invoice, and payment is synthetic:

- ids start with `SYN-`
- e-mail addresses end in `@synthetic.invalid`
- phones use the unassigned `+999` prefix
- payments are marked `sandbox: true`

## Tiers

| Tier | Organisations | Use |
|---|---:|---|
| `functional` | 96 | Lifecycle × vertical coverage, plus qualification overlays |
| `operational` | 1,000 | Operational portfolio shape |
| `scale` | 10,000 | Scale checkpoint. 100,000 is not generated here |

Egypt, UAE, and Saudi fixtures are synthetic markets only. They do not activate a production market.

## Qualification overlays

The existing lifecycle and subscription rows stay the billing oracle source. Additional fields record the Control Center cases that lifecycle alone does not name:

- verification: unregistered, pending, verified
- onboarding: not started, incomplete, complete
- migration: none, pending, blocked, done
- activity coverage: observed, never observed, stale, unavailable
- trial outcome: active, expired, converted
- grace: a past-due overlay, not a new subscription status
- never subscribed: a registered organisation with no subscription row

Unavailable or stale activity is a coverage state. It is not rewritten as a zero login.

Workforce rows cover the isolated operator roles, including offboarded, expired JIT, and multi-assignment identities. These are not real workforce approvals.

## Commands

```bash
npx tsx tools/synthetic/src/cli.ts functional --out /tmp/syn-functional.json
npx tsx tools/synthetic/src/cli.ts validate functional
npx tsx tools/synthetic/src/cli.ts guard-target --database-url "$DATABASE_URL"
```

`guard-target` accepts only a local database whose name contains `test` or `synthetic`. It refuses `kiorly.com`, AWS hosts, and any database name that does not identify an isolated test dataset.

A domain seed or reset must call `assertIsolatedDatabaseUrl` before writing. This change does not seed shared Test or production databases.

## Evidence

Unit coverage: `apps/api/src/ops/synthetic-oracle.unit.spec.ts`.
Integration safety check: `apps/api/test/ws-c-data.int.spec.ts`.
Hosted journeys and the 150 canonical cases remain **NOT_STARTED** until they run against a deployed, signed-in Test environment.
