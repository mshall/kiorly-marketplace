#!/usr/bin/env bash
# Self-test of aggregate.sh: the aggregate must FAIL for every broken state and PASS only when everything required succeeded. Runs in the `changes` job (about a second).
cd "$(dirname "$0")" || exit 2
fails=0
run() { # expected(0|1) name needs-json always selectable
  out="$(NEEDS="$3" ALWAYS="$4" SELECTABLE="$5" GITHUB_STEP_SUMMARY= ./aggregate.sh 2>&1)"; rc=$?
  if [ "$rc" = "$1" ]; then echo "ok   $2 (exit $rc)"; else echo "FAIL $2: expected exit $1, got $rc"; echo "$out"; fails=$((fails + 1)); fi
}
A='gate static'; S='integ=true web=false'
run 0 "all success, unselected web skipped"        '{"gate":{"result":"success"},"static":{"result":"success"},"integ":{"result":"success"},"web":{"result":"skipped"}}' "$A" "$S"
run 1 "always-on job failed"                        '{"gate":{"result":"success"},"static":{"result":"failure"},"integ":{"result":"skipped"},"web":{"result":"skipped"}}' "$A" "$S"
run 1 "always-on job cancelled"                     '{"gate":{"result":"cancelled"},"static":{"result":"success"},"integ":{"result":"success"},"web":{"result":"skipped"}}' "$A" "$S"
run 1 "selected job failed"                         '{"gate":{"result":"success"},"static":{"result":"success"},"integ":{"result":"failure"},"web":{"result":"skipped"}}' "$A" "$S"
run 1 "selected job skipped because upstream broke" '{"gate":{"result":"success"},"static":{"result":"success"},"integ":{"result":"skipped"},"web":{"result":"skipped"}}' "$A" "$S"
run 1 "unselected job ran and failed"               '{"gate":{"result":"success"},"static":{"result":"success"},"integ":{"result":"success"},"web":{"result":"failure"}}' "$A" "$S"
run 1 "job missing from needs"                      '{"gate":{"result":"success"},"static":{"result":"success"},"web":{"result":"skipped"}}' "$A" "$S"
run 0 "everything selected and green"               '{"gate":{"result":"success"},"static":{"result":"success"},"integ":{"result":"success"},"web":{"result":"success"}}' "$A" 'integ=true web=true'
# the boot-check job is mandatory: a failed, skipped (upstream broke) or missing result must fail the aggregate, exactly as the workflow lists it in ALWAYS
B='gate boot-check'
run 0 "boot-check success"                          '{"gate":{"result":"success"},"boot-check":{"result":"success"}}' "$B" ''
run 1 "boot-check failed"                           '{"gate":{"result":"success"},"boot-check":{"result":"failure"}}' "$B" ''
run 1 "boot-check skipped"                          '{"gate":{"result":"success"},"boot-check":{"result":"skipped"}}' "$B" ''
run 1 "boot-check missing from needs"               '{"gate":{"result":"success"}}' "$B" ''
# lighthouse (main-only, four matrix slices, V22.2): a matrix job reports one aggregate result; any failed or cancelled slice makes it failure/cancelled
L='gate'
run 0 "PR with site paths: lighthouse not selected and skipped" '{"gate":{"result":"success"},"site-audit":{"result":"success"},"lighthouse":{"result":"skipped"}}' "$L" 'site-audit=true lighthouse=false'
run 0 "main: site-audit and lighthouse selected and green"       '{"gate":{"result":"success"},"site-audit":{"result":"success"},"lighthouse":{"result":"success"}}' "$L" 'site-audit=true lighthouse=true'
run 1 "main: lighthouse selected but skipped (upstream broke)"   '{"gate":{"result":"success"},"site-audit":{"result":"success"},"lighthouse":{"result":"skipped"}}' "$L" 'site-audit=true lighthouse=true'
run 1 "main: a lighthouse slice failed"                          '{"gate":{"result":"success"},"site-audit":{"result":"success"},"lighthouse":{"result":"failure"}}' "$L" 'site-audit=true lighthouse=true'
run 1 "main: a lighthouse slice cancelled"                       '{"gate":{"result":"success"},"site-audit":{"result":"success"},"lighthouse":{"result":"cancelled"}}' "$L" 'site-audit=true lighthouse=true'
run 1 "PR: lighthouse ran although not selected"                 '{"gate":{"result":"success"},"site-audit":{"result":"success"},"lighthouse":{"result":"success"}}' "$L" 'site-audit=true lighthouse=false'
run 0 "main, no site paths: both unselected and skipped"         '{"gate":{"result":"success"},"site-audit":{"result":"skipped"},"lighthouse":{"result":"skipped"}}' "$L" 'site-audit=false lighthouse=false'
[ "$fails" = 0 ] && echo "aggregate self-test: all cases behave" || { echo "aggregate self-test: $fails case(s) wrong"; exit 1; }
