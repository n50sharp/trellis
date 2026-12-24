#!/usr/bin/env bash
# Run the spec-003 end-to-end privileged acceptance suite (core/e2e TestE2E003Acceptance: scenarios S1..S8
# of specs/003-m1-agent-thinks/spec.md) on Linux as root inside a disposable container (Ubuntu 24.04 LXD,
# see scripts/priv-linux.sh) and save the output to specs/003-m1-agent-thinks/e2e-linux.txt.
#
# Needs: root, Node 26 on PATH (the pinned runtime the agent launches use), the aux workspace installed
# (auxiliary/node_modules; installed here offline from the lockfile if missing and pnpm is present).
# Env:
#   TRELLIS_E2E_TEST_BIN  prebuilt test binary (go test -c -tags "$(bash scripts/go-tags.sh e2e privileged)" ./e2e/); default: go test
#   TRELLIS_E2E_BIN_DIR   prebuilt trellisd / trellis-boot (else the suite builds them with go)
#   TRELLIS_E2E_AUX_DIR   aux workspace with node_modules (default <repo>/auxiliary)
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "scripts/e2e003.sh must run as root inside a disposable Linux container (euid=$(id -u))" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GO_TAGS="$(bash "${ROOT}/scripts/go-tags.sh")"
E2E_TAGS="$(bash "${ROOT}/scripts/go-tags.sh" e2e privileged)"
# The suite may "go build" trellisd itself when no prebuilt one is found; GOFLAGS carries the tags there.
export GOFLAGS="${GOFLAGS:+${GOFLAGS} }-tags=${GO_TAGS}"
OUT="${ROOT}/specs/003-m1-agent-thinks/e2e-linux.txt"
AUX="${TRELLIS_E2E_AUX_DIR:-${ROOT}/auxiliary}"
mkdir -p "$(dirname "${OUT}")"

if ! command -v node >/dev/null 2>&1; then
  echo "node (Node 26) must be on PATH: trellis-aux, trellis-agent and the trellis CLI run on it" >&2
  exit 1
fi
if [[ ! -d "${AUX}/node_modules/.pnpm" ]]; then
  if command -v pnpm >/dev/null 2>&1; then
    (cd "${AUX}" && pnpm install --frozen-lockfile --offline)
  else
    echo "${AUX}/node_modules is missing and pnpm is not on PATH: install the aux workspace first" >&2
    exit 1
  fi
fi

RUN='^TestE2E003Acceptance$'
set +e
if [[ -n "${TRELLIS_E2E_TEST_BIN:-}" ]]; then
  (cd "${ROOT}/core/e2e" && "${TRELLIS_E2E_TEST_BIN}" -test.v -test.count=1 -test.timeout 30m -test.run "${RUN}") 2>&1 | tee "${OUT}"
  rc=${PIPESTATUS[0]}
else
  (cd "${ROOT}/core" && go test -v -count=1 -timeout 30m -tags "${E2E_TAGS}" -run "${RUN}" ./e2e/) 2>&1 | tee "${OUT}"
  rc=${PIPESTATUS[0]}
fi
set -e
echo "e2e003 exit ${rc} (output in ${OUT})"
exit "${rc}"
