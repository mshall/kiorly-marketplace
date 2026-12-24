# Rehearsal DRILL branches (G13 cases E and H)

Branches named `drill/...` exist only to be built by `Deploy to kx-test` (workflow_dispatch, input `ref`) inside a coordinator-granted TEST window.
They carry `DRILL_NEVER_MERGE.md` at the repository root. `drill-guard.mjs` (run by `npm run lint:vendor`, which CI runs) fails on that marker and on a head branch named `drill/...`, so a pull request from a drill branch can never be green and a drill tree can never land on main.

- Never open a pull request from a drill branch; never merge one; never cherry-pick from one.
- Delete the branch when the window is closed and the evidence is filed.
- The guard is additive: a normal branch is unaffected.
