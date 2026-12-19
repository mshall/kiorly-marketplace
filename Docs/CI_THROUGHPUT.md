# CI throughput (19 Dec 2026)

Cause of the merge queue: one shared pool of 20 concurrent standard-runner jobs (GitHub Free, user-owned account; larger runners and merge queue are not available to user accounts).
One PR run is 18 jobs and about 170-210 runner minutes (8 integration shards about 140 of them). Every merge of main re-runs CI for every remaining PR, and main CI queues behind them.

Changes (workflow only, no gate removed):
- api-integration: 4 runners x 2 jest processes (own database each, test/db-url.ts) instead of 8 runners x 1 process. Same suites, each exactly once; fewer jobs and less setup.
- `static` (lint + typecheck of api, ~2 min) gates the heavy jobs (integration, Playwright, SEO/Lighthouse): a PR that does not compile stops early.
- Duplicate suites skipped on push to main only (contract, flag-OFF and security-edge integration specs run inside the full shards there). PR runs still run them.
- Lighthouse runs on main only. PRs keep the SEO audit and the smoke + Core Web Vitals step. Risk: a performance budget miss is seen after merge.
- `ci-required` includes `static`. Zone-aware PR selection and class B main concurrency (never cancel in-flight main CI) are unchanged.
Not done (needs a founder decision, see PR description): move the repo to a GitHub organization (merge queue, Team plan), self-hosted runners.
