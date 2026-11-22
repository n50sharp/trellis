#!/usr/bin/env bash
# Run the spec-002 end-to-end privileged acceptance suite on Linux and save output
# to specs/002-m1-one-node/e2e-linux.txt.
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "scripts/e2e.sh must run as root inside a disposable Linux container (euid=$(id -u))" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GO_TAGS="$(bash "${ROOT}/scripts/go-tags.sh")"
E2E_TAGS="$(bash "${ROOT}/scripts/go-tags.sh" e2e privileged)"
# The suite may "go build" trellisd itself when no prebuilt one is found; GOFLAGS carries the tags there.
export GOFLAGS="${GOFLAGS:+${GOFLAGS} }-tags=${GO_TAGS}"
OUT="${ROOT}/specs/002-m1-one-node/e2e-linux.txt"
mkdir -p "$(dirname "${OUT}")"

cd "${ROOT}/core"
go test -v -count=1 -tags "${E2E_TAGS}" ./e2e/ 2>&1 | tee "${OUT}"
