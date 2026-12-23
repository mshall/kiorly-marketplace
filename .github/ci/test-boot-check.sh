#!/usr/bin/env bash
# Self-test of the boot check (.github/ci/boot-check.mjs): it must FAIL fast when the service role is unset, empty or invalid, and pass for the one valid role.
# Also runs the static image/deploy contract against the real files of this checkout. Runs in the `boot-check` job (about a second).
cd "$(dirname "$0")/../.." || exit 2
fails=0
run() { # expected(0|1) name [VAR=value ...] -- args
  want="$1"; name="$2"; shift 2
  out="$(env -u KIORLY_SERVICE_ROLE "$@" 2>&1)"; rc=$?
  if [ "$rc" = "$want" ]; then echo "ok   $name (exit $rc)"; else echo "FAIL $name: expected exit $want, got $rc"; echo "$out"; fails=$((fails + 1)); fi
}
B="node .github/ci/boot-check.mjs"
run 1 "role unset fails"                  $B
run 1 "role empty fails"                  KIORLY_SERVICE_ROLE= $B
run 1 "role blank fails"                  KIORLY_SERVICE_ROLE=" " $B
run 1 "unknown role fails"                KIORLY_SERVICE_ROLE=billing $B
run 1 "provider is not built here"        KIORLY_SERVICE_ROLE=provider $B
run 1 "monolith role 'all' fails"         KIORLY_SERVICE_ROLE=all $B
run 0 "marketplace passes"                KIORLY_SERVICE_ROLE=marketplace $B
run 0 "marketplace (case, spaces) passes" KIORLY_SERVICE_ROLE=" Marketplace " $B
run 0 "image + deploy contract holds"     KIORLY_SERVICE_ROLE=marketplace $B --static
# the role the image really bakes in (Dockerfile ENV from the deploy build-arg) must itself pass
role="$(grep -E '^\s*SERVICE_ROLE=marketplace\s*$' .github/workflows/deploy-kx-test-services.yml | head -1 | sed 's/.*=//;s/[[:space:]]//g')"
run 0 "deployed marketplace image role passes" KIORLY_SERVICE_ROLE="$role" $B
# a broken contract must fail: run the static check against a copy whose Dockerfile lost the ENV line
tmp="$(mktemp -d)"; mkdir -p "$tmp/apps/api" "$tmp/.github/workflows" "$tmp/.github/ci"
cp apps/api/docker-entrypoint.mjs "$tmp/apps/api/"; cp .github/workflows/deploy-kx-test-services.yml "$tmp/.github/workflows/"; cp .github/ci/boot-check.mjs "$tmp/.github/ci/"
grep -v '^ENV KIORLY_SERVICE_ROLE' apps/api/Dockerfile.service > "$tmp/apps/api/Dockerfile.service"
run 1 "contract without the ENV line fails" KIORLY_SERVICE_ROLE=marketplace node "$tmp/.github/ci/boot-check.mjs" --static
rm -rf "$tmp"
[ "$fails" = 0 ] && echo "boot-check self-test: all cases behave" || { echo "boot-check self-test: $fails case(s) wrong"; exit 1; }
