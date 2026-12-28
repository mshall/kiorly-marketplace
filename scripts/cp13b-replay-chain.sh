#!/usr/bin/env bash
# CP-13b / P12-20 runner: 3 runs of the audit outbox kill/restart/replay chain test on a private Postgres (127.0.0.1:5433, scratch databases only).
# Load gate: refuses to start at load >= 60. Features default OFF (the test enables nothing in the app). Output: one JSON per run + an aggregate line. Never pushes, never touches TEST or LIVE.
set -u
cd "$(dirname "$0")/../apps/api" || exit 2
RUNS=${CP13B_RUNS:-3}; OUT=${CP13B_OUTDIR:-$(mktemp -d)}
load=$(uptime | sed 's/.*load averages*: //' | awk '{gsub(",","",$1); print int($1)}')
if [ "$load" -ge 60 ]; then echo "load $load >= 60, not starting"; exit 3; fi
pass=0
for i in $(seq 1 "$RUNS"); do
  CP13B_OUT="$OUT/run$i.json" NODE_OPTIONS='--experimental-vm-modules --max-old-space-size=8192' \
    npx jest --selectProjects integration --runInBand --forceExit --testPathPatterns audit-outbox-replay-chain >"$OUT/run$i.log" 2>&1
  rc=$?; [ $rc -eq 0 ] && pass=$((pass+1)); echo "run $i exit $rc $(cat "$OUT/run$i.json" 2>/dev/null)"
done
echo "AGGREGATE: $pass of $RUNS runs passed (logs and JSON in $OUT)"
[ "$pass" -eq "$RUNS" ]
