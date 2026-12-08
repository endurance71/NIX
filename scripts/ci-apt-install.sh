#!/usr/bin/env bash
# Installs Ubuntu packages on a CI runner with bounded time and retries.
#
# A plain `apt-get update && apt-get install` once hung on a stalled package mirror until the
# 20-minute job limit (2026-12-08: every `runtime` job sat in "Video test tooling"). Each attempt
# here gets network timeouts and a hard time limit, and a failed attempt is retried a few times
# with a growing pause instead of blocking the whole job.
#
# Usage: scripts/ci-apt-install.sh <package> [<package> ...]
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <package> [<package> ...]" >&2
  exit 2
fi

ATTEMPTS="${CI_APT_ATTEMPTS:-3}"
ATTEMPT_TIMEOUT="${CI_APT_ATTEMPT_TIMEOUT:-90}"
APT_OPTIONS=(
  -o Acquire::Retries=3
  -o Acquire::http::Timeout=30
  -o Acquire::https::Timeout=30
  -o DPkg::Lock::Timeout=60
)

for attempt in $(seq 1 "$ATTEMPTS"); do
  if sudo timeout "$ATTEMPT_TIMEOUT" apt-get "${APT_OPTIONS[@]}" update \
    && sudo DEBIAN_FRONTEND=noninteractive timeout "$ATTEMPT_TIMEOUT" \
      apt-get "${APT_OPTIONS[@]}" install -y --no-install-recommends "$@"; then
    exit 0
  fi
  if [ "$attempt" -lt "$ATTEMPTS" ]; then
    pause=$((attempt * 15))
    echo "apt-get attempt $attempt of $ATTEMPTS failed or timed out; retrying in ${pause}s" >&2
    sleep "$pause"
  fi
done

echo "apt-get could not install: $* (after $ATTEMPTS attempts)" >&2
exit 1
