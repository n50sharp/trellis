#!/usr/bin/env bash
# Fail unless a Go binary was built with every default tag from scripts/go-tags.sh (T073, spec 006
# scenario 8): `go version -m <binary>` must list them in its `-tags=...` build setting.
# Usage: bash scripts/check-go-tags.sh <binary> [<binary> ...]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IFS=, read -r -a want <<<"$(bash "${ROOT}/scripts/go-tags.sh")"

if [[ $# -eq 0 ]]; then
  echo "usage: $0 <binary> [<binary> ...]" >&2
  exit 2
fi

rc=0
for bin in "$@"; do
  if [[ ! -f "${bin}" ]]; then
    echo "check-go-tags: ${bin} not found" >&2
    rc=1
    continue
  fi
  line="$(go version -m "${bin}" | awk '$1 == "build" && $2 ~ /^-tags=/ {print $2}')"
  tags=",${line#-tags=},"
  bad=0
  for t in "${want[@]}"; do
    if [[ -z "${line}" || "${tags}" != *",${t},"* ]]; then
      echo "check-go-tags: ${bin} was built without -tags ${t} (build settings: ${line:-no -tags}); rebuild with -tags \"\$(bash scripts/go-tags.sh)\"" >&2
      bad=1
    fi
  done
  if [[ "${bad}" == "1" ]]; then
    rc=1
  else
    echo "check-go-tags: ${bin} ok (${line})"
  fi
done
exit "${rc}"
