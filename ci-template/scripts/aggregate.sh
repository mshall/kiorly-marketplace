#!/usr/bin/env bash
# One aggregate verdict over `needs` (the ci-required job). Pure bash + jq so it can be unit-tested (.github/ci/test-aggregate.sh) and copied to any repo.
#   NEEDS       toJSON(needs) of the aggregate job
#   ALWAYS      space separated jobs that must be `success` on every run
#   SELECTABLE  space separated job=true|false pairs: `true` = change detection selected the job, so it must be `success`;
#               anything else = it was legitimately not selected, so it must be `skipped`.
#               A selected job that is skipped (an upstream job broke), failed or cancelled FAILS the aggregate; nothing unselected may have run.
#   SCOPE       optional label for the step summary
# Exit 0 = pass, 1 = fail.
set -uo pipefail
bad=0
res() { printf '%s' "$NEEDS" | jq -r --arg j "$1" '.[$j].result // "missing"'; }
for j in $ALWAYS; do
  r="$(res "$j")"; echo "$j: $r"
  [ "$r" = success ] || { echo "::error::$j is $r (always-on job must succeed)"; bad=1; }
done
for pair in $SELECTABLE; do
  j="${pair%%=*}"; sel="${pair#*=}"
  r="$(res "$j")"; echo "$j: $r (selected=$sel)"
  if [ "$sel" = true ]; then
    [ "$r" = success ] || { echo "::error::$j was selected and is $r"; bad=1; }
  else
    [ "$r" = skipped ] || { echo "::error::$j was not selected but is $r"; bad=1; }
  fi
done
[ -n "${GITHUB_STEP_SUMMARY:-}" ] && echo "selection scope: ${SCOPE:-unknown}" >> "$GITHUB_STEP_SUMMARY"
exit $bad
