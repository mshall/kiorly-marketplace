#!/usr/bin/env bash
# Dry run of the scratch-job path filter (F1 of the PR 664 review): a diff error must RUN the job, never skip it. Real git repositories in a temp dir, no network.
set -euo pipefail
S="$(cd "$(dirname "$0")" && pwd)/data-split-scratch-needed.sh"
T="$(mktemp -d)"; N="$(mktemp -d)"; trap 'rm -rf "$T" "$N"' EXIT
fail=0
expect() { local want="$1" label="$2"; shift 2; local got; got="$("$@" 2>/dev/null | head -1)"; if [ "$got" = "$want" ]; then echo "ok   $label -> $got"; else echo "FAIL $label: wanted $want, got '$got'"; fail=1; fi; }
cd "$T" && git init -q . && git config user.email t@t && git config user.name t
mkdir -p docs apps/api/prisma .github/workflows && echo a > docs/a.md && git add . && git commit -qm base && BASE="$(git rev-parse HEAD)"
echo b >> docs/a.md && git commit -qam docsonly
expect run=false "docs-only diff skips" bash "$S" "$BASE"
echo m > apps/api/prisma/schema.prisma && git add . && git commit -qm schema
expect run=true  "schema change runs" bash "$S" "$BASE"
git reset -q --hard "$BASE" && echo w > .github/workflows/ci.yml && git add . && git commit -qm wf
expect run=true  "workflow change runs" bash "$S" "$BASE"
git reset -q --hard "$BASE" && echo x >> docs/a.md && git commit -qam x
expect run=true  "unreachable base SHA (diff errors) runs, never skips" bash "$S" "0000000000000000000000000000000000000001"
expect run=true  "garbage base ref runs" bash "$S" "not-a-ref"
expect run=true  "empty base SHA runs" bash "$S" ""
expect run=true  "no argument runs" bash "$S"
# N1: a REACHABLE base but a failing `git diff` (the line `if ! files="$(git diff ...)"`): a git shim that fails only on `diff` must give run=true, never run=false.
SHIM="$(mktemp -d)"; REAL_GIT="$(command -v git)"
printf '#!/usr/bin/env bash\nif [ "${1:-}" = "diff" ]; then echo "fatal: shimmed diff failure" >&2; exit 128; fi\nexec "%s" "$@"\n' "$REAL_GIT" > "$SHIM/git"; chmod +x "$SHIM/git"
git reset -q --hard "$BASE" && echo y >> docs/a.md && git commit -qam y
expect run=false "control: same reachable base, real git, docs-only diff skips" bash "$S" "$BASE"
expect run=true  "reachable base but git diff itself fails runs, never skips (N1)" env PATH="$SHIM:$PATH" bash "$S" "$BASE"
rm -rf "$SHIM"
cd "$N"
expect run=true  "outside a git repository (diff errors) runs" bash "$S" "$BASE"
exit $fail
