# ci-template: the Kiorly CI pattern (proven on kiorly-marketplace)

Everything here is copied from, or generalised from, `.github/` of `mshall/kiorly-marketplace`. It needs only GitHub Free (standard hosted runners, no paid or larger runners) and removes no gate.
To publish it as reusable workflows, copy this folder to `mshall/kiorly-workspace` (`ci-template/` -> `.github/actions/` + `ci/`), and call the composite action as `mshall/kiorly-workspace/.github/actions/setup@<sha>`.

| Piece | File | What it does |
|---|---|---|
| Shared setup | `actions/setup/action.yml` | setup-node + npm download cache + `npm ci` (one retry on a network failure) + optional `prisma generate`. One place to change the Node version for every job. |
| Retry helper | `scripts/retry.sh` | `retry.sh 2 <cmd>`: for infrastructure steps only (npm ci, browser download, docker pull). Never wrap a test. |
| Change detection | `scripts/detect-changes.mjs` + `ci-paths.json` | Maps changed files to job flags. Only removes work from PR runs; main, a lockfile/CI change, 3000+ files or an API error run everything. |
| Aggregate | `scripts/aggregate.sh`, `scripts/test-aggregate.sh` | The single required check. Selected job must be `success`; not selected must be `skipped`; always-on must be `success`. A selected job that is skipped (upstream broke), failed or cancelled fails the aggregate. The self-test runs in CI. |
| Sharding | `scripts/shard.mjs` | Longest-first balanced shards from measured durations, `count x procs` equal bins (every jest process gets the same load), disjoint and complete (`--verify`). Refresh durations with `--from-log`. |
| Skeleton | `workflows/ci.example.yml` | static -> changes -> selectable sharded jobs -> `ci-required`. |

## Adopt in under 30 minutes

1. (3 min) Copy `actions/setup` to `.github/actions/setup`, `scripts/*` to `.github/ci/`, `workflows/ci.example.yml` to `.github/workflows/ci.yml`. `chmod +x .github/ci/*.sh`.
2. (5 min) In `ci.yml` keep your existing job names (branch rules and the deploy `workflow_run` use them). Replace each `setup-node` + `npm ci` pair with `uses: ./.github/actions/setup` (after checkout; set `working-directory` if the code is not at the root).
3. (7 min) Write `.github/ci/ci-paths.json` (see `ci-paths.example.json`). Put every path that can affect anything (CI files, lockfiles, shared packages, generated contracts) under `"full"`. Add the `changes` job and `if: needs.changes.outputs.<flag> == 'true'` on each selectable job. When unsure, list the path under `full`: the cost of a wrong "run everything" is minutes, the cost of a wrong skip is a missed regression.
4. (5 min) Add `ci-required` with `ALWAYS` (jobs that must always pass) and `SELECTABLE` (`job=<flag>` pairs); `needs:` must list every job named there. Make branch rules / merge checks require only `ci-required`. Keep `if: always()`.
5. (5 min) Sharding: run the suite once with the jest `--listTests` list and log durations; `node shard.mjs --from-log shard*.log --durations durations.json > new.json`; commit as `.github/ci/durations.json`. Refresh it when shards drift by more than 20 percent (the job log prints the planned seconds per process).
6. (5 min) Verify: open a PR that changes only a doc (expect only always-on jobs), one that changes a source file (expect the selected jobs) and one with a deliberately failing test (expect `ci-required` red). Compare durations against the previous run.

## Caching recipe (what is cached, key, who saves)

| Cache | Key | Saved by | Notes |
|---|---|---|---|
| npm download cache | setup-node `cache: npm`, key = hash of `package-lock.json` | every job (post step) | `npm ci` stays about 15 s; `node_modules` is not cached (restore costs as much as the install) |
| jest transform cache | `jest-<lockhash>-<shard>-<sha>` with restore-keys `...-<shard>-` | main only (`cache/save` with `if: always() && push && main`) | PRs restore and never save, so 100 PRs cannot evict main's entry; jest keys entries by content so a stale entry is never used |
| Playwright browsers | `playwright-<os>-<lockhash>` on `~/.cache/ms-playwright` | any job | still run `playwright install --with-deps` (apt packages); with the cache the download is skipped |
| Docker (postgres) | not cacheable on hosted runners | | the `services:` pull is about 15 s; keep one service per job that needs it |

## Rules the pattern keeps

* Concurrency: PR runs cancel older runs of the same PR only; main runs are never cancelled by a newer push.
* No required check is ever skipped to be green: unselected means skipped by `if`, and the aggregate verifies that it was legitimately unselected.
* Retries: infrastructure steps only (`retry.sh`); a failing assertion fails the job immediately.
* Duplicate suites: if a job already owns a suite on PRs (contract / flag-off / security specs) the shards exclude exactly that set and the plan step proves `shards + owned == jest --listTests`.
