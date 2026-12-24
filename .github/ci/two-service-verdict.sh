#!/usr/bin/env bash
# Verdict of the `two-service` aggregate job (unit-tested by .github/ci/test-selection-matrix.mjs).
#   SELECTED  the `changes` output two_service: `false` = change detection legitimately did not select the shards; anything else (true, empty, missing) = selected
#   RESULT    needs.two-service-shard.result
# skipped because unaffected = pass; skipped for any other reason (an upstream job such as `static` broke) = fail. Exit 0 = pass, 1 = fail.
set -uo pipefail
echo "shards: ${RESULT:-unset} (selected: ${SELECTED:-unset})"
if [ "${SELECTED:-}" = false ]; then
  [ "${RESULT:-}" = skipped ] && exit 0
  echo "two-service was not selected but is ${RESULT:-unset}"; exit 1
fi
[ "${RESULT:-}" = success ] && exit 0
echo "a two-service shard failed, was cancelled or did not run"; exit 1
