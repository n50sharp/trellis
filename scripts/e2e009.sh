#!/usr/bin/env bash
# Runner for the spec 009 privileged e2e009 suite on Linux (mission core, scenarios 1 to 6: LXD overlord,
# two LXD minions, the test app from TRELLIS_E2E_APP_ORIGIN, the host's tailnet identity as the owner on :4443).
# See docs/e2e009.md. Requires root, tailnet auth keys, LXD, TRELLIS_E2E_CHROME_DIR and TRELLIS_E2E_APP_ORIGIN
# unless --dry (prints the plan and runs the offline checks: no root, no key, no network; never prints a key).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_OUT="${REPO_ROOT}/docs/e2e009-linux.txt"
DRY=0
PATTERN='^TestE2E009MissionCore$'
PKGS='./e2e/e2e009/'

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

set_or_not() { if [[ -n "${1:-}" ]]; then echo "set"; else echo "unset"; fi; }

if [[ "${DRY}" -eq 1 ]]; then
  echo "[e2e009] DRY RUN (no root, no keys, no network):"
  echo "  repo_root:     ${REPO_ROOT}"
  echo "  log_out:       ${LOG_OUT}"
  echo "  go_tags:       ${GO_TAGS}"
  echo "  pattern:       ${PATTERN}"
  echo "  topology:      LXD overlord (trellis-test-e9-ov-*) + 2 LXD minions (trellis-test-e9-mn1-*, trellis-test-e9-mn2-*, nesting=true) + host tailnet owner on :4443/mission/"
  echo "  app_origin:    ${TRELLIS_E2E_APP_ORIGIN:-<required in live run; set by the orchestrator>}"
  echo "  app_cmd:       ${TRELLIS_E2E_APP_CMD:-<unset: web source only>}"
  echo "  change_half:   ${TRELLIS_E2E_CHANGE_HALF:-1} (0 skips the change half of S6)"
  echo "  trust_modes:   ${TRELLIS_E2E_TRUST_MODES:-1} (0 skips the trust modes subtests M1 to M4); sop_label: ${TRELLIS_E2E_SOP_LABEL:-<unset: M3 skips>}"
  echo "  ui_flow:       ${TRELLIS_E2E_UI_FLOW:-1} (0 skips the UI flow subtests U1 to U5: welcome, mission setup, team, operate, terminal)"
  echo "  fleet_tail:    ${TRELLIS_E2E_FLEET_TAIL:-1} (0 skips the fleet tail subtests F1 to F6: rules, rollback, traces, backup and restore, signed rollout, coexistence)"
  echo "  mission_file:  ${TRELLIS_E2E_MISSION_FILE:-core/e2e/e2e009/testdata/mission.json}"
  echo "  chrome_dir:    ${TRELLIS_E2E_CHROME_DIR:-<required in live run>}"
  echo "  owner_login:   ${TRELLIS_E2E_OWNER_LOGIN:-<auto-detected from tailscale status --json>}"
  echo "  auth keys:     minion $(set_or_not "${TRELLIS_E2E_AUTHKEY_FILE:-}"), overlord $(set_or_not "${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE:-}") (contents never printed)"
  echo "  scenarios:     S1 create+plan, S2 assign+reach minions, S3 execute through the app, S4 kanban/side panels/canvas,"
  echo "                 S5 chat alerts/approvals/steer, S6 capability gap -> change (change half on; TRELLIS_E2E_CHANGE_HALF=0 skips it)"
  echo "  would stage:   TRELLIS_E2E_RELEASE_DIR via scripts/release.sh (if unset)"
  echo "  would run:     (cd ${REPO_ROOT}/core && CGO_ENABLED=0 go test -v -tags ${GO_TAGS} -timeout 45m -count=1 -run '${PATTERN}' ${PKGS}) | tee -a ${LOG_OUT}"
  (cd "${REPO_ROOT}/core" && gofmt -l ./e2e/e2e009/ | (! grep .))
  (cd "${REPO_ROOT}/core" && go vet -tags "${GO_TAGS}" "${PKGS}")
  (cd "${REPO_ROOT}/core" && GOOS=windows go vet -tags "${GO_TAGS}" "${PKGS}")
  (cd "${REPO_ROOT}/core" && go test -count=1 -tags "${GO_TAGS}" -run '^TestUnit_' "${PKGS}")
  echo "[e2e009] dry check ok"
  exit 0
fi

if [[ "$(id -u)" -ne 0 && "${TRELLIS_E2E_NONROOT:-}" != "1" ]]; then
  echo "e2e009 requires root (sudo -E bash scripts/e2e009.sh) or TRELLIS_E2E_NONROOT=1 as an lxd group member" >&2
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
export TRELLIS_E2E_AUTHKEY_FILE TRELLIS_E2E_OVERLORD_AUTHKEY_FILE

if [[ ! -s "${TRELLIS_E2E_AUTHKEY_FILE}" ]]; then
  echo "missing or empty TRELLIS_E2E_AUTHKEY_FILE" >&2
  exit 1
fi
if [[ -z "${TRELLIS_E2E_CHROME_DIR:-}" || ! -d "${TRELLIS_E2E_CHROME_DIR}" ]]; then
  echo "missing or invalid TRELLIS_E2E_CHROME_DIR (must point to pinned chrome-headless-shell linux64 dir)" >&2
  exit 1
fi
if [[ -z "${TRELLIS_E2E_APP_ORIGIN:-}" ]]; then
  echo "missing TRELLIS_E2E_APP_ORIGIN (the test app origin, http(s)://host[:port]; the suite names no app)" >&2
  exit 1
fi

if [[ -z "${TRELLIS_E2E_RELEASE_DIR:-}" && -x "${REPO_ROOT}/scripts/release.sh" ]]; then
  REL_TMP="$(mktemp -d)"
  trap 'rm -rf "${REL_TMP}"' EXIT
  rel_args=("0.9.0-e2e" --out "${REL_TMP}" --allow-dirty --targets "linux/${LINUX_GOARCH}")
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
: > "${LOG_OUT}"
cd "${REPO_ROOT}/core"
set +e
TRELLIS_E2E_CHANGE_HALF="${TRELLIS_E2E_CHANGE_HALF:-1}" TRELLIS_E2E_TRUST_MODES="${TRELLIS_E2E_TRUST_MODES:-1}" TRELLIS_E2E_FLEET_TAIL="${TRELLIS_E2E_FLEET_TAIL:-1}" TRELLIS_E2E_UI_FLOW="${TRELLIS_E2E_UI_FLOW:-1}" TRELLIS_E2E_SOP_LABEL="${TRELLIS_E2E_SOP_LABEL:-}" CGO_ENABLED=0 go test -v -tags "${GO_TAGS}" -timeout 45m -count=1 -run "${PATTERN}" "${PKGS}" 2>&1 | tee -a "${LOG_OUT}"
rc=${PIPESTATUS[0]}
set -e
exit "${rc}"
