#!/usr/bin/env bash
# T188: Windows overlord lane. The overlord is installed on the Windows host (RYZEN_HOST, install.ps1 -Overlord);
# this Linux box runs the TestWinOv_ lane of e2e007 and the e2e006 S1-S11 checks against coordinators on that host.
# `--dry` prints the plan, touches no host, key or network. See docs/e2e-winov.md.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RYZEN_HOST="${RYZEN_HOST:-ryzen}"
STAGE_WIN='C:\ProgramData\trellis-e2e-winov'
STAGE_SCP='/C:/ProgramData/trellis-e2e-winov'
PORT007="${TRELLIS_E2E_COORD_PORT:-41997}"
PORT006="${TRELLIS_E2E_COORD_PORT006:-41998}"
LOG_OUT="${REPO_ROOT}/docs/e2e-winov.txt"
DRY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry|--dry-run) DRY=1; shift ;;
    --ryzen) RYZEN_HOST="$2"; shift 2 ;;
    *) echo "usage: $0 [--dry] [--ryzen host]" >&2; exit 2 ;;
  esac
done

if [[ "${DRY}" -ne 1 && "$(id -u)" -ne 0 ]]; then
  echo "e2e-winov.sh: the Linux side (privileged tests, trellisd minion) needs root; run: sudo -E RYZEN_HOST=${RYZEN_HOST} bash $0" >&2
  exit 2
fi

GO_TAGS="$(bash "${REPO_ROOT}/scripts/go-tags.sh" e2e privileged)"

if [[ "${DRY}" -eq 1 ]]; then
  echo "[e2e-winov] DRY RUN (zero ssh, zero keys, zero network):"
  echo "  windows_host: ${RYZEN_HOST}"
  echo "  stage_dir:    ${STAGE_WIN}"
  echo "  coordinators: e2e007 :${PORT007}, e2e006 :${PORT006} (on the Windows host)"
  echo "  go_tags:      ${GO_TAGS}"
  echo "  plan:"
  echo "    1. scripts/release.sh builds the dist; build e2e007.test.exe and e2e006.test.exe (GOOS=windows) and the Linux test binaries"
  echo "    2. stage dist + coordinator exes + keys on ${RYZEN_HOST} (scp), run scripts/e2e-winov.ps1 -Action Install"
  echo "       (install.ps1 -Overlord -From <dist>, then both coordinators attach to the TrellisBoot service)"
  echo "    3. here: TRELLIS_E2E_WINOV=1 go test e2e007 -run ^TestWinOv_  (install line, Linux minion, task, escalation, rollback, backup, restore --bump-epoch)"
  echo "    4. here: go test e2e006 -run ^TestS (role minion, coordinator on the Windows host)"
  echo "    5. scripts/e2e-winov.ps1 -Action Teardown (uninstall -Purge), log to ${LOG_OUT}"
  (cd "${REPO_ROOT}/core" && GOOS=windows go vet -tags "${GO_TAGS}" ./e2e/e2e006/ ./e2e/e2e007/)
  echo "[e2e-winov] dry check ok"
  exit 0
fi

TRELLIS_E2E_AUTHKEY_FILE="${TRELLIS_E2E_AUTHKEY_FILE:-${HOME}/.config/trellis-e2e/authkey}"
TRELLIS_E2E_OVERLORD_AUTHKEY_FILE="${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE:-${HOME}/.config/trellis-e2e/authkey-overlord}"
[[ -s "${TRELLIS_E2E_AUTHKEY_FILE}" ]] || { echo "missing TRELLIS_E2E_AUTHKEY_FILE" >&2; exit 1; }
[[ -s "${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE}" ]] || TRELLIS_E2E_OVERLORD_AUTHKEY_FILE="${TRELLIS_E2E_AUTHKEY_FILE}"

TMP="$(mktemp -d)"
STAGE="${TMP}/stage"
mkdir -p "${STAGE}"
cleanup() {
  ssh "${RYZEN_HOST}" "powershell -NoProfile -ExecutionPolicy Bypass -File ${STAGE_WIN}\\e2e-winov.ps1 -Action Teardown -StageDir ${STAGE_WIN}" >/dev/null 2>&1 || true
  ssh "${RYZEN_HOST}" "rmdir /S /Q \"${STAGE_WIN}\" >NUL 2>&1" || true
  rm -rf "${TMP}"
}
trap cleanup EXIT

REL="${TRELLIS_E2E_RELEASE_DIR:-}"
if [[ -z "${REL}" ]]; then
  REL="${TMP}/release"; mkdir -p "${REL}"
  rel_args=("0.7.0-e2e" --out "${REL}" --allow-dirty)
  [[ -n "${TRELLIS_RELEASE_KEY_FILE:-}" ]] || rel_args+=(--unsigned)
  bash "${REPO_ROOT}/scripts/release.sh" "${rel_args[@]}"
fi
cp -R "${REL}" "${STAGE}/release"
(
  cd "${REPO_ROOT}/core"
  for s in e2e007 e2e006; do
    CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go test -c -tags "${GO_TAGS}" -o "${STAGE}/${s}.test.exe" "./e2e/${s}"
    CGO_ENABLED=0 go test -c -tags "${GO_TAGS}" -o "${TMP}/${s}.test" "./e2e/${s}"
  done
)
cp "${REPO_ROOT}/scripts/e2e-winov.ps1" "${STAGE}/"
cp "${TRELLIS_E2E_AUTHKEY_FILE}" "${STAGE}/authkey"
cp "${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE}" "${STAGE}/authkey-overlord"
TOK="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
printf '%s\n' "${TOK}" > "${STAGE}/coord-token"
cp "${STAGE}/coord-token" "${TMP}/coord-token"

WIN_IP="$(ssh -G "${RYZEN_HOST}" | awk '/^hostname / {print $2; exit}')"
ssh "${RYZEN_HOST}" "if exist \"${STAGE_WIN}\" rmdir /S /Q \"${STAGE_WIN}\" & mkdir \"${STAGE_WIN}\""
scp -r "${STAGE}/." "${RYZEN_HOST}:${STAGE_SCP}"
ssh "${RYZEN_HOST}" "powershell -NoProfile -ExecutionPolicy Bypass -File ${STAGE_WIN}\\e2e-winov.ps1 -Action Install -StageDir ${STAGE_WIN} -Port007 ${PORT007} -Port006 ${PORT006}"

export TRELLIS_E2E_AUTHKEY_FILE TRELLIS_E2E_OVERLORD_AUTHKEY_FILE
export TRELLIS_E2E_COORD_TOKEN_FILE="${TMP}/coord-token" TRELLIS_E2E_ROLE=minion TRELLIS_E2E_RELEASE_DIR="${REL}"
mkdir -p "$(dirname "${LOG_OUT}")"
{
  RC=0
  TRELLIS_E2E_WINOV=1 TRELLIS_E2E_COORD_URL="http://${WIN_IP}:${PORT007}" "${TMP}/e2e007.test" -test.v -test.run '^TestWinOv_' || RC=$?
  TRELLIS_E2E_COORD_URL="http://${WIN_IP}:${PORT006}" "${TMP}/e2e006.test" -test.v -test.run '^TestS' || RC=$?
  exit "${RC}"
} 2>&1 | tee "${LOG_OUT}"
