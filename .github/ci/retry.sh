#!/usr/bin/env bash
# retry.sh <attempts> <command...>: run an INFRASTRUCTURE command (npm ci, browser download, docker pull) up to <attempts> times, 15 s apart.
# Use it only for steps that fail because of the network or a mirror, never for a test or a gate: a failing assertion must fail the job at once.
set -u
attempts="$1"; shift
n=1
until "$@"; do
  rc=$?
  if [ "$n" -ge "$attempts" ]; then echo "::error::'$*' failed after $n attempt(s) (exit $rc)"; exit "$rc"; fi
  echo "::warning::'$*' failed (exit $rc), retrying ($((n + 1))/$attempts) in 15 s"
  sleep 15; n=$((n + 1))
done
