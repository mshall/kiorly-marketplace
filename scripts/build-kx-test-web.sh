#!/usr/bin/env bash
# Builds patient web + ops for kx-test (arguments as scripts/build-frontends.sh). With HEALTH_TWIN=1 it first fetches the
# private Health Twin engine (E51) from the account's private S3 bucket. The package never enters git, the Actions cache
# or an artifact, and that build's output is not printed (this repository and its logs are public). Any failure builds
# the apps without the feature.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# kx-test serves one canonical admin origin (admin.test.kiorly.com, D-admin-single-origin): the ops build lifts the host-edition refusal of Business roles.
# Test only: this script is not used for pilot or production builds. Set VITE_ADMIN_SINGLE_ORIGIN=0 to build the previous behaviour.
export VITE_ADMIN_SINGLE_ORIGIN="${VITE_ADMIN_SINGLE_ORIGIN:-1}"

VERSION="0.4.2"
SHA256="3d57ddd29a79bbeb5f7934fe319bc7b52d7d536e6b130c41acfbb1c2569ff8cf"
BUCKET="${HEALTH_TWIN_BUCKET:-kx-private-packages-990597228737}"
DEST="apps/web/node_modules/@kiorex/health-twin"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP" "$ROOT/$DEST"' EXIT

with_health_twin() {
  local tgz="$TMP/health-twin.tgz"
  aws s3 cp "s3://${BUCKET}/health-twin/kiorex-health-twin-${VERSION}.tgz" "$tgz" --region "${AWS_REGION:-eu-central-1}" >/dev/null 2>&1 || return 1
  echo "${SHA256}  ${tgz}" | { sha256sum -c - 2>/dev/null || shasum -a 256 -c -; } >/dev/null || return 1
  rm -rf "$DEST" && mkdir -p "$DEST"
  tar -xzf "$tgz" -C "$DEST" --strip-components=1 || return 1
  # kx-test only (founder approval, 12 Dec 2026): the brain module is on, as generic reference anatomy with no patient data.
  # The other specialty modules stay off: there is no server-side authorization for them yet.
  (cd apps/web && npx tsc -p tsconfig.health-twin.json >/dev/null 2>&1) || return 1
  VITE_HEALTH_TWIN=1 VITE_HEALTH_TWIN_SPECIALTIES=brain scripts/build-frontends.sh "$@" >"$TMP/build.log" 2>&1 || return 1
  test -d apps/web/dist/health-twin/models
}

if [[ "${HEALTH_TWIN:-}" == "1" ]]; then
  if with_health_twin "$@"; then
    echo "OK  patient web includes Health Twin 3D ${VERSION}"
    exit 0
  fi
  echo "::warning::Health Twin 3D could not be built in; building without it."
  rm -rf "$DEST"
fi
VITE_HEALTH_TWIN= scripts/build-frontends.sh "$@"
