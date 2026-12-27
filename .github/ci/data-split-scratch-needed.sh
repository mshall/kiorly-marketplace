#!/usr/bin/env bash
# Does a pull request need the data-split baseline scratch job? Prints `run=true` or `run=false` (for $GITHUB_OUTPUT). FAIL CLOSED: any doubt (no base SHA, git diff fails, shallow or
# unreachable history) prints run=true; the only way to print run=false is a diff that succeeded and lists none of the paths that can change the generated pair.
# usage: data-split-scratch-needed.sh <base-sha>   (run inside the checkout; compares <base-sha>...HEAD)
set -uo pipefail
PATHS='^(apps/api/prisma/|apps/api/boundaries/|apps/api/scripts/(data-split|module-dependency-map)|scripts/platform-src\.mjs|libs\.lock\.json|\.github/workflows/ci\.yml|\.github/ci/data-split-scratch-needed\.sh)'
base="${1:-}"
if [ -z "$base" ]; then echo "run=true"; echo "no base SHA: running the scratch check" >&2; exit 0; fi
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1 || ! git rev-parse --verify -q "${base}^{commit}" >/dev/null 2>&1; then echo "run=true"; echo "not a git work tree or base commit not reachable: running the scratch check (fail closed)" >&2; exit 0; fi
if ! files="$(git diff --name-only "$base"...HEAD 2>/dev/null)"; then echo "run=true"; echo "git diff failed: running the scratch check (fail closed)" >&2; exit 0; fi
if grep -E -q "$PATHS" <<<"$files"; then echo "run=true"
else echo "run=false"; echo "no path that can change the generated pair is in this diff: skipped" >&2; fi
