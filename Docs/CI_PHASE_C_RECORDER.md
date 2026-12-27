# Decision 12 Phase C shadow-comparison recorder (W495, CI-12C)

Status labels: BUILT and FIXTURE_TESTED by `.github/ci/test-phase-c.mjs`; the live ledger starts only after the merge (section 8). Nothing here is proof of Phase C: it is the instrument that collects the proof.

Founder approval CI-12C (26 Dec 2026): selective PR CI stays; Phase C proof is mandatory: at least 7 days AND 30 representative PRs, a shadow full-suite comparison on a representative sample, zero unexplained missed regressions; main keeps the full suite. Constraints unchanged: GitHub Free, zero incremental spend, no gate weakening, `ci-required` semantics (skipped because unaffected = pass, skipped because broken = fail), no required check removed.

## 1. What is recorded for each PR
| Event (`ledger.jsonl`, one JSON object per line, append-only) | Written by | Content |
|---|---|---|
| `selection` | PR CI (`changes` job step "Phase C selection record", artifact `phase-c-selection`, 90 days), collected after merge | PR, head sha, run id, file count, risk classes and the primary class, scope, which selection outputs were on or off, selected and skipped job groups, count of skipped integration suites, whether the selection was narrowed, whether the PR is in the shadow sample and why, whether a force-full switch was on |
| `comparison` | collector | PR run: conclusion, runner minutes, wall duration, queue time, per-group results. Full run: source (`main` or `shadow`), run id, runner minutes, per-group results. Result: `missed_candidates` (skipped by the selection and failed in the full run, or an integration partial selection that failed in the full run), `other_full_failures`, `false_positive_candidates`, `accurate`, `status` (`OK` or `MISSED_CANDIDATE`) |
| `shadow_requested` | collector | PR, merge sha, temporary branch name (counts toward the daily cap) |
| `shadow_dispatch_failed` | collector | same fields plus `error` (full text). Written instead of `shadow_requested` when creating the branch or dispatching failed. Does NOT count toward the daily cap, is retried on the next run, at most 3 attempts per PR in total (live requests plus failures; a legacy `shadow_requested` carrying `dispatch_error` counts as a failure). A live request with no run after 6 h is retried as well. Worst case when every dispatch fails: at most `PHASE_C_MAX_SHADOW_PER_DAY` attempts per collector run (6-hourly, so up to 16 attempts a day at the default) and 3 per PR for its lifetime. |
| `skip` | collector | PR merged after the clock start but without a successful PR run or without the selection artifact (not counted; reason recorded) |
| `triage` | `stats.mjs triage` (human) | verdict `confirmed_miss`, `flake` or `unrelated_drift`, short note |
The file lives on the branch `phase-c-ledger` of this repository (`ledger.jsonl`, `clock.json`), written only by the `phase-c-collect` workflow with fast-forward pushes. No secrets, no patient data, no real data: only PR numbers, shas, class labels, job names and durations.

## 2. Where the "full" result comes from (cost first)
1. The main push run on the PR's merge commit (`head_sha` equal to the merge commit, completed with success or failure). Main already runs everything, so this costs 0 added minutes.
2. Only when no completed main run exists (coalesced or cancelled by the main concurrency group) and the PR is in the sample: the collector creates the branch `phase-c-shadow/pr-<N>` at the merge commit and dispatches `ci.yml` on it (`workflow_dispatch`, which the `changes` job treats as a full run). It never merges, never blocks a PR (it runs after merge), never runs for a PR whose own selection was already full, waits 90 minutes after the merge for the main run first, and runs at most `PHASE_C_MAX_SHADOW_PER_DAY` (repository variable, default 4) per UTC day. The temporary branch is deleted after the comparison.
Pairing is by exact commit. A main run of a later commit is never used for an earlier PR (it could contain other PRs' defects).

## 3. Sampling rule (representative, deterministic, bounded)
- A PR is narrowed when the selection turned at least one group off. Only narrowed PRs need a comparison; a PR whose selection was full already is the full run (recorded, not sampled).
- Classes (ten from CI-12C plus the extra labels `ci-infra` and `test-only`; `test-only` marks spec files under `apps/api/test*`, is not one of the ten coverage classes, is always sampled, and a changed path that matches no class is `ambiguous`, which makes `decide()` run the full scope), assigned from changed paths by `phase-c/lib.mjs`: `docs`, `ui`, `backend`, `shared-library`, `api` (controllers, DTOs, OpenAPI), `database` (Prisma, migrations), `financial` (pay, payout, billing, ledger, invoice, commission, wallet, settlement, refund, finance, fee, accounting, tax), `security` (auth, mfa, crypto, secret, rbac, permission, identity, session, csrf, cors, jwt, oauth, passkey, audit, consent, edge), `cross-repo` (provider pin, two-service suites, route map, boundaries, contracts, OpenAPI), `ambiguous` (any path no rule knows, 3000+ files, empty list). A PR can carry several classes; the highest-risk one is the primary.
- High-risk classes are ALWAYS sampled when narrowed: `financial`, `security`, `database`, `cross-repo`, `shared-library`, `ambiguous`, `ci-infra`.
- Other narrowed PRs are sampled by a deterministic hash of the PR number against a per-class rate: `docs` 0.15, `ui` 0.5, `backend` 0.5, `api` 0.75 (same PR number, same decision; reproducible, not tunable per PR; override with the `PHASE_C_RATES` JSON variable only with a ledger note).
- Representativeness is a counter, not a hope: `stats.mjs` lists every class that has fewer than 2 compared PRs; the proof criteria are not met while any of the ten is below that minimum. If a class stays thin, the coordinator can raise its rate or dispatch a shadow run manually (`workflow_dispatch` of `ci.yml` on a branch at a merged commit) and add the comparison by hand with a ledger note.

## 4. Counters and criteria (`node .github/ci/phase-c/stats.mjs --ledger-dir <checkout of phase-c-ledger>`)
Prints: clock start, days elapsed of 7, PRs recorded, PRs narrowed, PRs sampled and compared of 30, PRs waiting for a full result, missed failures (confirmed, open candidates, explained), false-positive candidates, classification accuracy, classes below the minimum, PR run runner minutes mean and wall duration and queue time (p50, p95), full runs compared (shadow versus reused main runs) and the TOTAL ADDED runner minutes of shadow runs.
`ready_for_coordinator_review` is true only when: the clock exists and 7 days elapsed, 30 narrowed PRs have a comparison, all ten classes have at least 2, and there is no confirmed miss and no open candidate. It is not a proof statement: Phase C also needs the historical regression replay and the seeded integration failures (Decision 12, section 9), and the coordinator decides.
Definitions: `classification accuracy` = (compared PRs minus confirmed misses minus open candidates) divided by compared PRs. `false_positive_candidates` is a heuristic: a group the selection turned on, that passed on the PR and on the full run, when no changed file lies under the group's own paths and the selection was not a global fallback (workflow, library, lockfile or unknown path: those are conservative on purpose). It measures wasted minutes, never a defect.

## 5. Rollback to conservative (one switch, no code change)
Repository variables (Settings, Secrets and variables, Actions, Variables; read by the `changes` job):
| Variable | Effect |
|---|---|
| `CI_FORCE_FULL=true` | every pull request runs the full suite (all selectable groups on, no integration suite skipped). `ci-required` then requires all of them (selected but skipped = fail). Any other value does nothing |
| `CI_FORCE_FULL_CLASSES=financial,database` | the full suite for PRs touching those classes only (class names as in section 3) |
Tested by `test-phase-c.mjs` ("rollback" tests): a PR that is web-only and narrowed by default becomes full with the variable set, the reasons say so, and the aggregate fails if a forced group is then skipped. Unset the variable to return to selective runs. To set or clear it: `gh variable set CI_FORCE_FULL --body true --repo mshall/kiorly-marketplace` / `gh variable delete CI_FORCE_FULL --repo mshall/kiorly-marketplace`. Main, release and deploy runs are full regardless.

## 6. Missed-regression response procedure
A missed regression is a `MISSED_CANDIDATE` comparison that triage confirms: a job the selection skipped (or only partly ran) failed on the full run of the same commit, because of that PR's change.
1. Triage within one working day: open the full run's failed job, decide `confirmed_miss`, `flake` (rerun passes, known flaky list) or `unrelated_drift` (the failure comes from a different change); `node .github/ci/phase-c/stats.mjs --ledger-dir <dir> triage <pr> <verdict> "<note>"`. An untriaged candidate blocks the readiness flag.
2. Identify the rule: which selection rule skipped the job (`changed-zones.mjs` reasons are in the PR run log; the class and scope are in the `selection` event).
3. Restrict it at once: `gh variable set CI_FORCE_FULL_CLASSES --body "<classes of the PR>"` (add to the existing list), which restores the full-suite requirement for that class. Do NOT set `CI_FORCE_FULL=true` unless the miss is systemic (see 7).
4. Root cause: write the cause in the ledger note and in the PR or issue that fixes it (wrong import-graph edge, a suite that reads files at runtime, a shared helper treated as local, a classification rule that missed a path).
5. Regression test: add the PR's changed-path set as a scenario to `test-selection-matrix.mjs` (red against the old rule, green after the fix) and, if the class label was wrong, to `test-phase-c.mjs`.
6. Fix the rule, merge it through the normal gated PR, then revalidate: compare the next sampled PRs of that class; keep the class forced until at least 3 narrowed PRs of it show `OK` (record the date).
7. Remove the class from `CI_FORCE_FULL_CLASSES`, record the removal in the ledger notes, and send a mailbox FYI. Systemic means: the same rule family misses twice, the cause is in the shared scan or in the aggregate logic, or a financial or security class misses at all with an unknown cause: then set `CI_FORCE_FULL=true`, tell the coordinator, and keep it on until the root cause has a merged fix and two further sampled PRs per affected class pass.
Never: disable selective CI wholesale for a single localized miss, edit the ledger lines (append a correcting event instead), hide a candidate by lowering a threshold, or count a confirmed miss as explained.

## 7. Cost and load (labels)
- Per PR: the record step runs inside the existing `changes` job (about 1 second of node plus the artifact upload, MEASURED value in the PR that merged this recorder, see the W495 report). No extra job, no extra runner.
- `phase-c-collect`: one small job every 6 hours (about a minute, MEASURED in the report); API calls use the workflow token, not the agents' shared budget.
- Shadow runs: at most 4 per day by default; each costs about the full-minus-selective difference of a marketplace run (W455 MEASURED means: full 111.3, selective 37.1 runner minutes, so about 74 added minutes per shadow run, ESTIMATE as an upper bound of about 300 added minutes per day; the repository is public, so the minutes are not billed, and the cap bounds queue pressure). Shadow runs use the `workflow_dispatch` concurrency group of their own branch and queue behind PR runs only by runner availability; lower the cap with `PHASE_C_MAX_SHADOW_PER_DAY` if the queue grows.
- The expected cheap path is the main push run (0 added minutes); shadow runs only fill gaps.

## 8. Clock
The clock is `clock.json` on the `phase-c-ledger` branch, created by the first `phase-c-collect` run after the recorder is on main (`start` = that run's time, or `clock_start` given on the manual first run). Only PRs merged after the start whose PR run carried the recorder are counted. At start: 0 of 7 days, 0 of 30 PRs.

## 9. Limits
Job-level comparison: the comparison says which job group failed on the full run, not which suite inside a skipped integration shard (the `partial-suite-selection` kind marks that the selection ran only part of the integration suites, so a failing shard on the full run is a candidate to triage). The static recorder cannot see runtime wiring. Provider-services is not covered yet (its CI has no selective path to compare: docs-only regex only). Contract artifact, real-pair smoke and `impact.json` are separate Phase B items.
