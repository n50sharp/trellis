#!/usr/bin/env bash
# Runner for spec 007 privileged e2e007 suite on Linux (scenarios S01, S03-S14; LXD containers optional).
# Requires root for OS agent accounts, nftables/fence, and LXD containers unless --dry or unit tests only.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_OUT="${REPO_ROOT}/docs/e2e007-linux.txt"
DRY=0
PATTERN='^TestS(0[13-9]|1[0-4])_'
PKGS='./e2e/e2e007/'

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry|--dry-run) DRY=1; shift ;;
    --run) PATTERN="$2"; shift 2 ;;
    *) echo "usage: $0 [--dry] [--run <go-test-regex>]" >&2; exit 2 ;;
  esac
done

GO_TAGS="$(bash "${REPO_ROOT}/scripts/go-tags.sh" e2e privileged)"

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) LINUX_GOARCH="amd64" ;;
  aarch64|arm64) LINUX_GOARCH="arm64" ;;
  *) echo "unsupported arch ${ARCH}" >&2; exit 1 ;;
esac

if [[ "${DRY}" -eq 1 ]]; then
  echo "[e2e007] DRY RUN (zero network, zero keys, zero root):"
  echo "  repo_root: ${REPO_ROOT}"
  echo "  log_out:   ${LOG_OUT}"
  echo "  go_tags:   ${GO_TAGS}"
  echo "  pattern:   ${PATTERN}"
  echo "  would build/stage: TRELLIS_E2E_RELEASE_DIR via scripts/release.sh"
  echo "  would run: (cd ${REPO_ROOT}/core && CGO_ENABLED=0 go test -v -tags \"${GO_TAGS}\" -timeout 30m -count=1 -run \"${PATTERN}\" ${PKGS}) | tee ${LOG_OUT}"
  (cd "${REPO_ROOT}/core" && gofmt -l ./e2e/e2e007/ | (! grep .))
  (cd "${REPO_ROOT}/core" && go vet -tags "${GO_TAGS}" "${PKGS}")
  (cd "${REPO_ROOT}/core" && go test -tags "${GO_TAGS}" -run '^TestUnit_' "${PKGS}")
  echo "[e2e007] dry check ok"
  exit 0
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "e2e007 requires root (run with sudo -E bash scripts/e2e007.sh)" >&2
  exit 1
fi

if [[ -z "${TRELLIS_E2E_AUTHKEY_FILE:-}" ]]; then
  if [[ -s "${HOME}/.config/trellis-e2e/authkey" ]]; then
    TRELLIS_E2E_AUTHKEY_FILE="${HOME}/.config/trellis-e2e/authkey"
  else
    TRELLIS_E2E_AUTHKEY_FILE="/etc/trellis/e2e-authkey"
  fi
fi
if [[ -z "${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE:-}" ]]; then
  if [[ -s "${HOME}/.config/trellis-e2e/authkey-overlord" ]]; then
    TRELLIS_E2E_OVERLORD_AUTHKEY_FILE="${HOME}/.config/trellis-e2e/authkey-overlord"
  else
    TRELLIS_E2E_OVERLORD_AUTHKEY_FILE="${TRELLIS_E2E_AUTHKEY_FILE}"
  fi
fi
export TRELLIS_E2E_AUTHKEY_FILE
export TRELLIS_E2E_OVERLORD_AUTHKEY_FILE
export TRELLIS_E2E_ROLE="${TRELLIS_E2E_ROLE:-overlord}"

if [[ ! -s "${TRELLIS_E2E_AUTHKEY_FILE}" ]]; then
  echo "missing or empty TRELLIS_E2E_AUTHKEY_FILE=${TRELLIS_E2E_AUTHKEY_FILE}" >&2
  exit 1
fi

if [[ -z "${TRELLIS_E2E_RELEASE_DIR:-}" && -x "${REPO_ROOT}/scripts/release.sh" ]]; then
  REL_TMP="$(mktemp -d)"
  trap 'rm -rf "${REL_TMP}"' EXIT
  rel_args=("0.7.0-e2e" --out "${REL_TMP}" --allow-dirty)
  if [[ -z "${TRELLIS_RELEASE_KEY_FILE:-}" ]]; then
    rel_args+=(--unsigned)
  fi
  bash "${REPO_ROOT}/scripts/release.sh" "${rel_args[@]}"
  export TRELLIS_E2E_RELEASE_DIR="${REL_TMP}"
fi

if [[ -z "${TRELLIS_E2E_BIN_DIR:-}" && -n "${TRELLIS_E2E_RELEASE_DIR:-}" && -d "${TRELLIS_E2E_RELEASE_DIR}/linux-${LINUX_GOARCH}" ]]; then
  export TRELLIS_E2E_BIN_DIR="${TRELLIS_E2E_RELEASE_DIR}/linux-${LINUX_GOARCH}"
fi

mkdir -p "$(dirname "${LOG_OUT}")"
cd "${REPO_ROOT}/core"
set +e
CGO_ENABLED=0 go test -v -tags "${GO_TAGS}" -timeout 30m -count=1 -run "${PATTERN}" "${PKGS}" 2>&1 | tee "${LOG_OUT}"
rc=${PIPESTATUS[0]}
set -e
exit "${rc}"
