#!/usr/bin/env bash
# T153 (spec 011 design decision 8, scenario 7; PRD E24-S03): Linux-side runner for the Windows permanent proof.
# Copies winperm.ps1 to the elevated ssh host and runs the first half. Only with --reboot (explicit flag, owner
# rule) it then restarts the host, waits (ssh retry up to 5 min) and runs -AfterReboot. Writes
# docs/windows-permanent.txt. --dry prints the plan and needs no host.
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RYZEN_HOST="${RYZEN_HOST:-ryzen}"
STAGE_WIN='C:\ProgramData\trellis-winperm'
STAGE_SCP='/C:/ProgramData/trellis-winperm'
LOG_OUT="${REPO_ROOT}/docs/windows-permanent.txt"
NODE="${WINPERM_NODE:-${RYZEN_HOST}}"; TRELLISD="${TRELLISD_BIN:-trellisd}"
DRY=0; REBOOT=0 # owner rule: never restart the owner's PC unasked; the restart half runs only with --reboot
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry|--dry-run) DRY=1; shift ;;
    --reboot) REBOOT=1; shift ;;
    --no-reboot) REBOOT=0; shift ;;
    --node) NODE="$2"; shift 2 ;;
    --ryzen) RYZEN_HOST="$2"; shift 2 ;;
    *) echo "usage: $0 [--dry] [--reboot|--no-reboot] [--ryzen host] [--node id]" >&2; exit 2 ;;
  esac
done
PS="powershell -NoProfile -ExecutionPolicy Bypass -File ${STAGE_WIN}\\winperm.ps1"
if [[ "${DRY}" -eq 1 ]]; then
  echo "[winperm-win] DRY RUN (zero ssh):"
  echo "  host:   ${RYZEN_HOST}   log: ${LOG_OUT}"
  echo "  checks: Defender real-time protection; TrellisBoot service (Automatic, recovery restart without limit, LocalSystem);"
  echo "          exe path C:\\Program Files\\Trellis\\bin\\trellisd.exe; Authenticode signature status and signer;"
  echo "          trellisd doctor exit 0; kill trellis-boot and wait for the service to return"
  echo "  reboot: ssh ${RYZEN_HOST} \"${PS} -Reboot\" then ssh retry up to 300 s, then -AfterReboot"
  echo "          (service started in session 0 with no logged-in user; node online in \`trellisd node list\` run HERE on the overlord, matching node id ${NODE}, retry 12x10 s)"
  echo "  1) ssh ${RYZEN_HOST} \"mkdir ${STAGE_WIN}\" && scp scripts/winperm.ps1 ${RYZEN_HOST}:${STAGE_SCP}/"
  echo "  2) ssh ${RYZEN_HOST} \"${PS} -Reboot\""
  echo "  3) ssh ${RYZEN_HOST} \"${PS} -AfterReboot\""
  echo "  4) ${TRELLISD} node list | grep ${NODE}   (on the overlord, not on the minion)"
  echo "  5) write ${LOG_OUT}; exit 0 only if both halves end with PASS"
  exit 0
fi
OUT="$(mktemp)"; trap 'rm -f "${OUT}"' EXIT
{
  echo "winperm T153 $(date -u +%FT%TZ) host=${RYZEN_HOST}"
  ssh "${RYZEN_HOST}" "if not exist \"${STAGE_WIN}\" mkdir \"${STAGE_WIN}\"" || true
  scp "${REPO_ROOT}/scripts/winperm.ps1" "${RYZEN_HOST}:${STAGE_SCP}/winperm.ps1"
  if [[ "${REBOOT}" -eq 1 ]]; then ssh "${RYZEN_HOST}" "${PS} -Reboot"; else ssh "${RYZEN_HOST}" "${PS}"; fi
  echo "first half exit=$?"
  if [[ "${REBOOT}" -eq 1 ]]; then
    echo "waiting for reboot (ssh retry up to 300 s)"
    sleep 25
    up=0
    for _ in $(seq 1 60); do
      if ssh -o ConnectTimeout=4 -o BatchMode=yes "${RYZEN_HOST}" "echo up" >/dev/null 2>&1; then up=1; break; fi
      sleep 5
    done
    if [[ "${up}" -ne 1 ]]; then echo "[FAIL] host did not return within 5 minutes"; echo FAIL; exit 1; fi
    ssh "${RYZEN_HOST}" "${PS} -AfterReboot"
    echo "after-reboot exit=$?"
    nl=""; ok=0
    for _ in $(seq 1 12); do
      nl="$(${TRELLISD} node list 2>&1)" && grep -F -- "${NODE}" <<<"${nl}" | grep -qiv 'offline\|down' && { ok=1; break; }
      sleep 10
    done
    if [[ "${ok}" -eq 1 ]]; then echo "[PASS] node online in trellisd node list (overlord): ${NODE}"
    else echo "[FAIL] node online in trellisd node list (overlord): ${NODE}: $(tr '\n' '|' <<<"${nl}")"; fi
  fi
} 2>&1 | tee "${OUT}"
mkdir -p "$(dirname "${LOG_OUT}")"; cp "${OUT}" "${LOG_OUT}"
! grep -q '^\[FAIL\]\|^FAIL' "${OUT}" && grep -q '^PASS' "${OUT}"
