#!/usr/bin/env bash
# Refresh the vendored @kiorly/contracts tarball (no GitHub Packages needed).
# Usage: scripts/vendor-contracts.sh [path-to-kiorly-contracts]   (default: ../kiorly-contracts, the sibling checkout)
# Builds + packs the contracts repo, copies the tarball to vendor/, repoints apps/api/package.json and refreshes the lockfile.
# Commit vendor/*.tgz, apps/api/package.json, package-lock.json and libs.lock.json (sha256 digests) together. Old tarballs are removed.
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="${1:-../kiorly-contracts}"
[ -f "$SRC/package.json" ] || { echo "kiorly-contracts not found at $SRC" >&2; exit 1; }
VERSION="$(node -p "require('$SRC/package.json').version")"
(cd "$SRC" && npm run pack:local >/dev/null)
TGZ="kiorly-contracts-$VERSION.tgz"
[ -f "$SRC/dist-pack/$TGZ" ] || { echo "missing $SRC/dist-pack/$TGZ" >&2; exit 1; }
mkdir -p vendor
find vendor -name 'kiorly-contracts-*.tgz' ! -name "$TGZ" -delete
cp "$SRC/dist-pack/$TGZ" "vendor/$TGZ"
node -e "
const fs=require('fs');const p='apps/api/package.json';const j=JSON.parse(fs.readFileSync(p,'utf8'));
j.dependencies['@kiorly/contracts']='file:../../vendor/$TGZ';fs.writeFileSync(p,JSON.stringify(j,null,2)+'\n');"
npm install --package-lock-only --ignore-scripts >/dev/null
node scripts/vendor-integrity.mjs --update >/dev/null  # refresh the sha256 digests in libs.lock.json
echo "vendored @kiorly/contracts $VERSION -> vendor/$TGZ"
