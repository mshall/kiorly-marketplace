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
cp apps/api/docker-entrypoint.mjs apps/api/entrypoint-role.mjs "$tmp/apps/api/"; cp .github/workflows/deploy-kx-test-services.yml "$tmp/.github/workflows/"; cp .github/ci/boot-check.mjs "$tmp/.github/ci/"
grep -v '^ENV KIORLY_SERVICE_ROLE' apps/api/Dockerfile.service > "$tmp/apps/api/Dockerfile.service"
run 1 "contract without the ENV line fails" KIORLY_SERVICE_ROLE=marketplace node "$tmp/.github/ci/boot-check.mjs" --static
rm -rf "$tmp"

# compose environment check (the 23 Dec TEST crash loop): minimal fixtures in the shape of kiorly-workspace infra/tofu/deploy/compose
cdir="$(mktemp -d)"; mkdir -p "$cdir/test"
mk() { # peer-url-for-api role-for-api remote-flag peer-marketplace
  cat > "$cdir/docker-compose.yml" <<EOF
services:
  platform-api:
    environment: { NODE_ENV: production, KIORLY_SERVICE_ROLE: $2, $1 SEPARATION_PORT_CALLER: marketplace }
  platform-jobs:
    environment: { NODE_ENV: production, KIORLY_SERVICE_ROLE: marketplace, SEPARATION_PEER_PROVIDER_URL: "http://platform-provider:4020" }
  platform-provider:
    environment: { NODE_ENV: production, KIORLY_SERVICE_ROLE: provider, SEPARATION_PORT_OWNER_READ_MARKETPLACE_REMOTE: "\${R:-$3}", $4 SEPARATION_PORT_CALLER: provider }
EOF
}
C="node .github/ci/boot-check.mjs --compose $cdir"
mk 'SEPARATION_PEER_PROVIDER_URL: "http://platform-provider:4020",' marketplace true 'SEPARATION_PEER_MARKETPLACE_URL: "http://platform-api:4000",'
run 0 "compose: complete environment passes" $C
mk '' marketplace true 'SEPARATION_PEER_MARKETPLACE_URL: "http://platform-api:4000",'
run 1 "compose: marketplace without SEPARATION_PEER_PROVIDER_URL fails (23 Dec crash loop)" $C
mk 'SEPARATION_PEER_PROVIDER_URL: "http://platform-provider:4020",' billing true 'SEPARATION_PEER_MARKETPLACE_URL: "http://platform-api:4000",'
run 1 "compose: wrong KIORLY_SERVICE_ROLE fails" $C
mk 'SEPARATION_PEER_PROVIDER_URL: "http://platform-provider:4020",' marketplace true ''
run 1 "compose: provider with a remote port and no SEPARATION_PEER_MARKETPLACE_URL fails" $C
mk 'SEPARATION_PEER_PROVIDER_URL: "http://platform-provider:4020",' marketplace false ''
run 0 "compose: provider with no remote port needs no marketplace peer" $C
mk 'SEPARATION_PEER_PROVIDER_URL: "not-a-url",' marketplace false ''
run 1 "compose: peer URL that is not http(s) fails" $C
rm -rf "$cdir"
[ "$fails" = 0 ] && echo "boot-check self-test: all cases behave" || { echo "boot-check self-test: $fails case(s) wrong"; exit 1; }
