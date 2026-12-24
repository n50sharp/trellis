#!/usr/bin/env bash
# Run the spec-004 end-to-end privileged acceptance suite (scenarios 1..9 of
# specs/004-m1-agent-remembers/spec.md) on Linux as root inside a disposable Ubuntu 24.04 LXD container,
# and save output to docs/e2e004-linux.txt (or TRELLIS_E2E_OUT).
#
# Needs: root, Node 26 on PATH, auxiliary/node_modules installed (installed offline from lockfile if missing
# and pnpm is present), and prebuilt trellisd + trellis-boot in bin/linux-<arch>/ or TRELLIS_E2E_BIN_DIR
# (or Go toolchain to build them).
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "scripts/e2e004.sh must run as root inside a disposable Linux container (euid=$(id -u))" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GO_TAGS="$(bash "${ROOT}/scripts/go-tags.sh")"
OUT="${TRELLIS_E2E_OUT:-${ROOT}/docs/e2e004-linux.txt}"
AUX="${TRELLIS_E2E_AUX_DIR:-${ROOT}/auxiliary}"
mkdir -p "$(dirname "${OUT}")"

if ! command -v node >/dev/null 2>&1; then
  echo "node (Node 26) must be on PATH" >&2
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

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) GOARCH="amd64" ;;
  aarch64|arm64) GOARCH="arm64" ;;
  *) echo "unsupported arch ${ARCH}" >&2; exit 1 ;;
esac

BIN_DIR="${TRELLIS_E2E_BIN_DIR:-${ROOT}/bin/linux-${GOARCH}}"
if [[ ! -x "${BIN_DIR}/trellisd" || ! -x "${BIN_DIR}/trellis-boot" ]]; then
  if command -v go >/dev/null 2>&1; then
    mkdir -p "${BIN_DIR}"
    (cd "${ROOT}/core" && CGO_ENABLED=0 go build -tags "${GO_TAGS}" -o "${BIN_DIR}/" ./cmd/trellisd ./cmd/trellis-boot)
  else
    echo "trellisd/trellis-boot missing in ${BIN_DIR} and go is not on PATH" >&2
    exit 1
  fi
fi
export TRELLIS_E2E_BIN_DIR="${BIN_DIR}"
export TRELLIS_E2E_AUX_DIR="${AUX}"

set +e
node "${ROOT}/scripts/e2e004/suite.ts" 2>&1 | tee "${OUT}"
rc=${PIPESTATUS[0]}
set -e
echo "e2e004 exit ${rc} (output in ${OUT})"
exit "${rc}"
