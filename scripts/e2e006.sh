#!/usr/bin/env bash
# Run the spec-006 end-to-end privileged acceptance suite (scenarios 1..11 of
# specs/006-m2-the-fleet/spec.md) with a Linux overlord and Linux/LXD minions,
# and save output to docs/e2e006-linux.txt (or TRELLIS_E2E_OUT).
#
# Flags:
#   --dry, --dry-run    Print planned checks and command without requiring root, key, or network.
#
# Env:
#   TRELLIS_E2E_OUT                    Output log path (default: <repo>/docs/e2e006-linux.txt)
#   TRELLIS_E2E_AUTHKEY_FILE           Pending auth key file for minions (default: ~/.config/trellis-e2e/authkey)
#   TRELLIS_E2E_OVERLORD_AUTHKEY_FILE  Overlord-tagged auth key file (default: ~/.config/trellis-e2e/authkey-overlord)
#   TRELLIS_E2E_MEMBER_AUTHKEY_FILE    Ordinary-device (no tag) auth key file, used only by scenario 8's port scan
#                                      (default: ~/.config/trellis-e2e/authkey-member)
#   TRELLIS_E2E_LXD                    1 to run LXD minion and LXD overlord power-cut (default: 1 when lxc is present)
#   TRELLIS_E2E_TEST_BIN               Prebuilt test binary (go test -c -tags "$(bash scripts/go-tags.sh e2e privileged)" ./e2e/e2e006)
#   TRELLIS_E2E_BIN_DIR                Prebuilt trellisd directory (default: <repo>/bin/linux-<arch>)
set -euo pipefail

DRY="${TRELLIS_E2E_DRY:-0}"
for arg in "$@"; do
  case "$arg" in
    --dry|--dry-run) DRY=1 ;;
    -h|--help)
      sed -n '2,16p' "$0"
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
OUT="${TRELLIS_E2E_OUT:-${ROOT}/docs/e2e006-linux.txt}"
AUTHKEY_FILE="${TRELLIS_E2E_AUTHKEY_FILE:-${HOME}/.config/trellis-e2e/authkey}"
OVERLORD_KEY_FILE="${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE:-${HOME}/.config/trellis-e2e/authkey-overlord}"
MEMBER_KEY_FILE="${TRELLIS_E2E_MEMBER_AUTHKEY_FILE:-${HOME}/.config/trellis-e2e/authkey-member}"

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) GOARCH="amd64" ;;
  aarch64|arm64) GOARCH="arm64" ;;
  *) echo "unsupported arch ${ARCH}" >&2; exit 1 ;;
esac
BIN_DIR="${TRELLIS_E2E_BIN_DIR:-${ROOT}/bin/linux-${GOARCH}}"
if [[ -z "${TRELLIS_E2E_LXD:-}" ]]; then
  if command -v lxc >/dev/null 2>&1; then
    LXD="1"
  else
    LXD="0"
  fi
else
  LXD="${TRELLIS_E2E_LXD}"
fi
RUN='^TestS(0[1-9]|1[01])_'

if [[ "${DRY}" == "1" ]]; then
  echo "[dry-run] root=${ROOT}"
  echo "[dry-run] out=${OUT}"
  echo "[dry-run] role=overlord"
  echo "[dry-run] lxd=${LXD}"
  echo "[dry-run] bin_dir=${BIN_DIR}"
  echo "[dry-run] authkey_file=${AUTHKEY_FILE}"
  echo "[dry-run] overlord_authkey_file=${OVERLORD_KEY_FILE}"
  echo "[dry-run] member_authkey_file=${MEMBER_KEY_FILE}"
  if [[ -n "${TRELLIS_E2E_TEST_BIN:-}" ]]; then
    echo "[dry-run] cmd: ${TRELLIS_E2E_TEST_BIN} -test.v -test.count=1 -test.timeout 30m -test.run ${RUN}"
  else
    echo "[dry-run] cmd: (cd ${ROOT}/core && go test -v -count=1 -timeout 30m -tags ${E2E_TAGS} -run ${RUN} ./e2e/e2e006)"
  fi
  exit 0
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "scripts/e2e006.sh must run as root (euid=$(id -u))" >&2
  exit 1
fi

for kv in "TRELLIS_E2E_AUTHKEY_FILE:${AUTHKEY_FILE}" "TRELLIS_E2E_OVERLORD_AUTHKEY_FILE:${OVERLORD_KEY_FILE}" "TRELLIS_E2E_MEMBER_AUTHKEY_FILE:${MEMBER_KEY_FILE}"; do
  var="${kv%%:*}"
  path="${kv#*:}"
  if [[ ! -s "${path}" ]]; then
    echo "${var} missing or empty at ${path}" >&2
    exit 1
  fi
done

mkdir -p "$(dirname "${OUT}")"

if [[ ! -x "${BIN_DIR}/trellisd" ]]; then
  if command -v go >/dev/null 2>&1; then
    mkdir -p "${BIN_DIR}"
    (cd "${ROOT}/core" && CGO_ENABLED=0 go build -tags "${GO_TAGS}" -o "${BIN_DIR}/" ./cmd/trellisd)
  else
    echo "trellisd missing in ${BIN_DIR} and go is not on PATH" >&2
    exit 1
  fi
fi

export TRELLIS_E2E_ROLE="overlord"
export TRELLIS_E2E_LXD="${LXD}"
export TRELLIS_E2E_BIN_DIR="${BIN_DIR}"
export TRELLIS_E2E_REPO_ROOT="${ROOT}"
export TRELLIS_E2E_AUTHKEY_FILE="${AUTHKEY_FILE}"
export TRELLIS_E2E_OVERLORD_AUTHKEY_FILE="${OVERLORD_KEY_FILE}"
export TRELLIS_E2E_MEMBER_AUTHKEY_FILE="${MEMBER_KEY_FILE}"

set +e
if [[ -n "${TRELLIS_E2E_TEST_BIN:-}" ]]; then
  (cd "${ROOT}" && "${TRELLIS_E2E_TEST_BIN}" -test.v -test.count=1 -test.timeout 30m -test.run "${RUN}") 2>&1 | tee "${OUT}"
  rc=${PIPESTATUS[0]}
else
  (cd "${ROOT}/core" && go test -v -count=1 -timeout 30m -tags "${E2E_TAGS}" -run "${RUN}" ./e2e/e2e006) 2>&1 | tee "${OUT}"
  rc=${PIPESTATUS[0]}
fi
set -e
echo "e2e006 exit ${rc} (output in ${OUT})"
exit "${rc}"
