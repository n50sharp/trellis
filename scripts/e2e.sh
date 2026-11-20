#!/usr/bin/env bash
# Run the spec-002 end-to-end privileged acceptance suite on Linux and save output
# to specs/002-m1-one-node/e2e-linux.txt.
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "scripts/e2e.sh must run as root inside a disposable Linux container (euid=$(id -u))" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${ROOT}/specs/002-m1-one-node/e2e-linux.txt"
mkdir -p "$(dirname "${OUT}")"

cd "${ROOT}/core"
go test -v -count=1 -tags 'e2e privileged' ./e2e/ 2>&1 | tee "${OUT}"
