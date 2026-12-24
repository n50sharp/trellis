#!/usr/bin/env bash
# Run the spec-005 end-to-end privileged acceptance suite (scenarios 1..8 of
# specs/005-m1-agent-works-unattended/spec.md) on Linux as root inside a disposable Ubuntu 24.04 LXD container,
# and save output to docs/e2e005-linux.txt (or TRELLIS_E2E_OUT).
#
# Flags:
#   --dry, --dry-run    Print planned checks and command without requiring root or running tests.
#
# Env:
#   TRELLIS_E2E_OUT       Output log path (default: <repo>/docs/e2e005-linux.txt)
#   TRELLIS_E2E_TEST_BIN  Prebuilt test binary (go test -c -tags "$(bash scripts/go-tags.sh e2e privileged)" ./e2e/e2e005)
#   TRELLIS_E2E_BIN_DIR   Prebuilt trellisd + trellis-boot (default: <repo>/bin/linux-<arch>)
#   TRELLIS_E2E_AUX_DIR   Aux workspace with node_modules (default: <repo>/auxiliary)
set -euo pipefail

DRY="${TRELLIS_E2E_DRY:-0}"
for arg in "$@"; do
  case "$arg" in
    --dry|--dry-run) DRY=1 ;;
    -h|--help)
      sed -n '2,14p' "$0"
      exit 0
      ;;
    *)
      echo "unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GO_TAGS="$(bash "${ROOT}/scripts/go-tags.sh")"
E2E_TAGS="$(bash "${ROOT}/scripts/go-tags.sh" e2e privileged)"
# The suite may "go build" trellisd itself when no prebuilt one is found; GOFLAGS carries the tags there.
export GOFLAGS="${GOFLAGS:+${GOFLAGS} }-tags=${GO_TAGS}"
OUT="${TRELLIS_E2E_OUT:-${ROOT}/docs/e2e005-linux.txt}"
AUX="${TRELLIS_E2E_AUX_DIR:-${ROOT}/auxiliary}"

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) GOARCH="amd64" ;;
  aarch64|arm64) GOARCH="arm64" ;;
  *) echo "unsupported arch ${ARCH}" >&2; exit 1 ;;
esac
BIN_DIR="${TRELLIS_E2E_BIN_DIR:-${ROOT}/bin/linux-${GOARCH}}"
RUN='^TestE2E005Acceptance$'

if [[ "${DRY}" == "1" ]]; then
  echo "[dry-run] root=${ROOT}"
  echo "[dry-run] out=${OUT}"
  echo "[dry-run] aux=${AUX}"
  echo "[dry-run] bin_dir=${BIN_DIR}"
  if [[ -n "${TRELLIS_E2E_TEST_BIN:-}" ]]; then
    echo "[dry-run] cmd: ${TRELLIS_E2E_TEST_BIN} -test.v -test.count=1 -test.timeout 30m -test.run ${RUN}"
  else
    echo "[dry-run] cmd: (cd ${ROOT}/core && go test -v -count=1 -timeout 30m -tags ${E2E_TAGS} -run ${RUN} ./e2e/e2e005)"
  fi
  exit 0
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "scripts/e2e005.sh must run as root inside a disposable Linux container (euid=$(id -u))" >&2
  exit 1
fi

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
if [[ -n "${TRELLIS_E2E_TEST_BIN:-}" ]]; then
  (cd "${ROOT}" && "${TRELLIS_E2E_TEST_BIN}" -test.v -test.count=1 -test.timeout 30m -test.run "${RUN}") 2>&1 | tee "${OUT}"
  rc=${PIPESTATUS[0]}
else
  (cd "${ROOT}/core" && go test -v -count=1 -timeout 30m -tags "${E2E_TAGS}" -run "${RUN}" ./e2e/e2e005) 2>&1 | tee "${OUT}"
  rc=${PIPESTATUS[0]}
fi
set -e
echo "e2e005 exit ${rc} (output in ${OUT})"
exit "${rc}"
