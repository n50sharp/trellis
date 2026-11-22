#!/usr/bin/env bash
# Single source of truth for the Go build tags every trellisd build and test binary uses (T073, spec 006
# scenario 8 "Minion never listens"). ts_omit_peerapiserver drops Tailscale's built-in PeerAPI server
# (Taildrop, peer DNS), which tsnet otherwise starts on a random tailnet port; Trellis uses none of it.
#
# Usage: bash scripts/go-tags.sh [extra-tag ...]
#   prints the default tags plus any extra tags as one comma-separated list for `go ... -tags`, e.g.
#   go test -tags "$(bash scripts/go-tags.sh e2e privileged)" ./e2e/e2e006
# scripts/go-tags.ps1 reads DEFAULT_TAGS from this file, so change the list here only.
set -euo pipefail

DEFAULT_TAGS="ts_omit_peerapiserver"

tags=()
for t in ${DEFAULT_TAGS} "$@"; do
  # accept "e2e privileged" or "e2e,privileged" as one argument too
  for u in ${t//,/ }; do
    seen=0
    for have in "${tags[@]+"${tags[@]}"}"; do
      [[ "${have}" == "${u}" ]] && seen=1
    done
    [[ "${seen}" == "0" ]] && tags+=("${u}")
  done
done
(IFS=,; echo "${tags[*]}")
