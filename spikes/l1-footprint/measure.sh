#!/usr/bin/env bash
# Spike L1 measurement runner for Linux (docs/spec/03-architecture.md §3.5, §14).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o "${TMP_DIR}/probe-stripped" ./probe
CGO_ENABLED=0 go build -trimpath -o "${TMP_DIR}/probe-unstripped" ./probe

"${TMP_DIR}/probe-stripped" > "${TMP_DIR}/stripped.json"
"${TMP_DIR}/probe-unstripped" > "${TMP_DIR}/unstripped.json"
node ./node-idle.mjs > "${TMP_DIR}/node.json"

cat "${TMP_DIR}/stripped.json"
cat "${TMP_DIR}/unstripped.json"
cat "${TMP_DIR}/node.json"

go run . \
  -stripped "${TMP_DIR}/stripped.json" \
  -unstripped "${TMP_DIR}/unstripped.json" \
  -node "${TMP_DIR}/node.json"
