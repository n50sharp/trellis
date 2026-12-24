#!/usr/bin/env bash
# Runs spec 010 Windows lane (T133) for e2e009 suite on Windows host `ryzen` (elevated ssh session) against a Linux
# coordinator that runs as root in a throwaway LXD container (its admin socket is root-only); a proxy device
# exposes the coordinator port on this host for the Ryzen. Output streams back live.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RYZEN_HOST="${RYZEN_HOST:-ryzen}"
STAGE_WIN='C:\ProgramData\trellis-e2e009-run'
STAGE_SCP='/C:/ProgramData/trellis-e2e009-run'
LOG_OUT="${REPO_ROOT}/docs/e2e009-windows.txt"
DRY=0
PATTERN='^TestWinLane_(Defender|Minion|ChangeHalf)$' # pattern has '|' inside parens; the ps1 passes it as one argv element
COORD_PID=""
COORD_TMP=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry|--dry-run) DRY=1; shift ;;
    --ryzen) RYZEN_HOST="$2"; shift 2 ;;
    --run) PATTERN="$2"; shift 2 ;;
    *) echo "usage: $0 [--dry] [--ryzen host] [--run <go-test-regex>]" >&2; exit 2 ;;
  esac
done

BUILD_TAGS="$(bash "${REPO_ROOT}/scripts/go-tags.sh")"
GO_TAGS="$(bash "${REPO_ROOT}/scripts/go-tags.sh" e2e privileged)"

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) LINUX_GOARCH="amd64" ;;
  aarch64|arm64) LINUX_GOARCH="arm64" ;;
  *) echo "unsupported arch ${ARCH}" >&2; exit 1 ;;
esac

if [[ "${DRY}" -eq 1 ]]; then
  echo "[e2e009-win] DRY RUN (zero ssh, zero keys, zero network):"
  echo "  repo_root:  ${REPO_ROOT}"
  echo "  ryzen_host: ${RYZEN_HOST}"
  echo "  stage_dir:  ${STAGE_WIN}"
  echo "  log_out:    ${LOG_OUT}"
  echo "  go_tags:    ${GO_TAGS}"
  echo "  pattern:    ${PATTERN}"
  echo "  would build: TRELLIS_E2E_RELEASE_DIR via scripts/release.sh + e2e009-linux.test + e2e009.test.exe"
  echo "  would stage: release/, bin/windows-amd64, policy, schema, auxiliary (via untar.mjs), scripts/e2e009.ps1, release-pubkey.txt"
  (cd "${REPO_ROOT}/core" && GOOS=windows go vet -tags "${GO_TAGS}" ./e2e/e2e009/)
  echo "[e2e009-win] dry check ok"
  exit 0
fi

cleanup() {
  lxc delete -f trellis-e2e009-coord >/dev/null 2>&1 || true
  if [[ -n "${COORD_PID}" ]]; then
    kill "${COORD_PID}" >/dev/null 2>&1 || true
    wait "${COORD_PID}" >/dev/null 2>&1 || true
  fi
  if [[ -n "${COORD_TMP}" ]]; then
    rm -rf "${COORD_TMP}"
  fi
  if [[ "${KEEP_STAGE:-0}" == "1" ]]; then
    ssh "${RYZEN_HOST}" "schtasks /Delete /TN TrellisE2E009 /F >NUL 2>&1" || true
  else
    ssh "${RYZEN_HOST}" "schtasks /Delete /TN TrellisE2E009 /F >NUL 2>&1 & rmdir /S /Q \"${STAGE_WIN}\" >NUL 2>&1" || true
  fi
}
trap cleanup EXIT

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
if [[ ! -s "${TRELLIS_E2E_AUTHKEY_FILE}" ]]; then
  echo "missing or empty TRELLIS_E2E_AUTHKEY_FILE=${TRELLIS_E2E_AUTHKEY_FILE}" >&2
  exit 1
fi

COORD_TMP="$(mktemp -d)"
STAGE_LOCAL="${COORD_TMP}/stage"
mkdir -p "${STAGE_LOCAL}/bin/windows-amd64" "${STAGE_LOCAL}/scripts"

if [[ -z "${TRELLIS_E2E_RELEASE_DIR:-}" ]]; then
  REL_TMP="${COORD_TMP}/release"
  mkdir -p "${REL_TMP}"
  rel_args=("0.7.0-e2e" --out "${REL_TMP}" --allow-dirty)
  if [[ -z "${TRELLIS_RELEASE_KEY_FILE:-}" ]]; then
    rel_args+=(--unsigned)
  fi
  bash "${REPO_ROOT}/scripts/release.sh" "${rel_args[@]}"
  export TRELLIS_E2E_RELEASE_DIR="${REL_TMP}"
fi

cp -R "${TRELLIS_E2E_RELEASE_DIR}" "${STAGE_LOCAL}/release"
cp "${TRELLIS_E2E_RELEASE_DIR}/linux-${LINUX_GOARCH}/trellisd" "${COORD_TMP}/trellisd"
cp "${TRELLIS_E2E_RELEASE_DIR}/windows-amd64/trellisd.exe" "${STAGE_LOCAL}/bin/windows-amd64/trellisd.exe"
cp "${TRELLIS_E2E_RELEASE_DIR}/windows-amd64/trellis-boot.exe" "${STAGE_LOCAL}/bin/windows-amd64/trellis-boot.exe"

(
  cd "${REPO_ROOT}/core"
  CGO_ENABLED=0 GOOS=linux GOARCH="${LINUX_GOARCH}" go test -c -tags "${GO_TAGS}" -o "${COORD_TMP}/e2e009-linux.test" ./e2e/e2e009
  CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go test -c -tags "${GO_TAGS}" -o "${STAGE_LOCAL}/e2e009.test.exe" ./e2e/e2e009
)

cp -R "${REPO_ROOT}/policy" "${STAGE_LOCAL}/policy"
cp -R "${REPO_ROOT}/schema" "${STAGE_LOCAL}/schema"
cp "${REPO_ROOT}/scripts/e2e009.ps1" "${STAGE_LOCAL}/scripts/e2e009.ps1"
cp "${TRELLIS_E2E_AUTHKEY_FILE}" "${STAGE_LOCAL}/authkey"

if [[ -n "${TRELLIS_RELEASE_KEY_FILE:-}" && -r "${TRELLIS_RELEASE_KEY_FILE}" ]]; then
  node "${REPO_ROOT}/auxiliary/scripts/sign-artifact.mts" pubkey --key-file "${TRELLIS_RELEASE_KEY_FILE}" > "${STAGE_LOCAL}/release-pubkey.txt"
fi

# Stage auxiliary/ (without node_modules) with tar and untar.mjs on Windows (from when the folder was called aux).
tar --exclude='node_modules' --exclude='.git' -C "${REPO_ROOT}" -czf "${STAGE_LOCAL}/aux.tgz" auxiliary
cat > "${STAGE_LOCAL}/untar.mjs" << 'EOF'
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
const gz = fs.readFileSync(process.argv[2]);
const tar = zlib.gunzipSync(gz);
const dst = process.argv[3];
for (let off = 0; off + 512 <= tar.length; ) {
  const hdr = tar.subarray(off, off + 512);
  if (hdr.every((b) => b === 0)) break;
  const name = hdr.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
  const prefix = hdr.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
  const rel = prefix ? `${prefix}/${name}` : name;
  const size = parseInt(hdr.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim() || "0", 8);
  const type = String.fromCharCode(hdr[156]);
  off += 512;
  const full = path.join(dst, rel);
  if (type === "5") {
    fs.mkdirSync(full, { recursive: true });
  } else if (type === "0" || type === "\0") {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, tar.subarray(off, off + size));
  }
  off += Math.ceil(size / 512) * 512;
}
EOF

HOST_IP="${TRELLIS_E2E_COORD_HOST:-}"
if [[ -z "${HOST_IP}" ]]; then
  WIN_IP="$(ssh -G "${RYZEN_HOST}" | awk '/^hostname / {print $2; exit}' || true)"
  if [[ -n "${WIN_IP}" ]]; then
    HOST_IP="$(ip route get "${WIN_IP}" 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}' || true)"
  fi
fi
if [[ -z "${HOST_IP}" ]]; then
  HOST_IP="$(hostname -I | awk '{print $1}')"
fi
if [[ -z "${HOST_IP}" ]]; then
  echo "could not determine coordinator IP reachable from ${RYZEN_HOST}; set TRELLIS_E2E_COORD_HOST" >&2
  exit 1
fi

COORD_PORT="${TRELLIS_E2E_COORD_PORT:-41997}"
COORD_TOK="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
printf '%s\n' "${COORD_TOK}" > "${COORD_TMP}/coord-token"
cp "${COORD_TMP}/coord-token" "${STAGE_LOCAL}/coord-token"

# The coordinator drives the overlord over its root-only admin socket, so it runs as root in a throwaway
# LXD container; a proxy device exposes its port on this host's tailnet address for the Ryzen.
CTR=trellis-e2e009-coord
lxc delete -f "${CTR}" >/dev/null 2>&1 || true
lxc launch -q 12a0de07e168 "${CTR}"
for _ in $(seq 1 60); do timeout -k 2 5 lxc exec "${CTR}" -- true >/dev/null 2>&1 && break; sleep 1; done # a fresh container can hang lxc exec forever
sleep 3
lxc exec "${CTR}" -- mkdir -p /c/rel /c/keys
lxc file push -q "${COORD_TMP}/e2e009-linux.test" "${CTR}/c/coord.test"
lxc file push -q "${COORD_TMP}/trellisd" "${CTR}/c/trellisd"
lxc file push -q "${COORD_TMP}/coord-token" "${CTR}/c/keys/coord-token"
lxc file push -q "${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE}" "${CTR}/c/keys/authkey-overlord"
lxc file push -q "${TRELLIS_E2E_AUTHKEY_FILE}" "${CTR}/c/keys/authkey"
lxc file push -q -r "${REPO_ROOT}/policy" "${CTR}/c/"
lxc file push -q -r "${TRELLIS_E2E_RELEASE_DIR}" "${CTR}/c/"
lxc exec "${CTR}" -- sh -c "rmdir /c/rel; mv /c/$(basename "${TRELLIS_E2E_RELEASE_DIR}") /c/rel"
lxc exec "${CTR}" -- sh -c 'chmod 755 /c/coord.test /c/trellisd; chmod 600 /c/keys/*; ls /c/rel | head -3' 
lxc config device add "${CTR}" coordport proxy listen="tcp:${HOST_IP}:${COORD_PORT}" connect="tcp:127.0.0.1:${COORD_PORT}" bind=host >/dev/null
lxc exec "${CTR}" --env TRELLIS_E2E_CHANGE_HALF="${TRELLIS_E2E_CHANGE_HALF:-1}" --env TRELLIS_E2E_TRUST_MODES="${TRELLIS_E2E_TRUST_MODES:-1}" --env TRELLIS_E2E_SOP_LABEL="${TRELLIS_E2E_SOP_LABEL:-}" --env TRELLIS_E2E_COORDINATOR=1 --env TRELLIS_E2E_MINION_OS=windows --env "TRELLIS_E2E_COORD_LISTEN=127.0.0.1:${COORD_PORT}" \
  --env TRELLIS_E2E_COORD_TOKEN_FILE=/c/keys/coord-token --env TRELLIS_E2E_OVERLORD_AUTHKEY_FILE=/c/keys/authkey-overlord --env TRELLIS_E2E_AUTHKEY_FILE=/c/keys/authkey \
  --env TRELLIS_E2E_REPO_ROOT=/c --env TRELLIS_E2E_TRELLISD_BIN=/c/trellisd --env TRELLIS_E2E_POLICY_DIR=/c/policy \
  --env TRELLIS_E2E_RELEASE_DIR=/c/rel -- /c/coord.test -test.v -test.timeout=45m -test.run='^TestWinLane_Coordinator$' > "${COORD_TMP}/coord.log" 2>&1 &
COORD_PID=$!

READY=0
for _ in $(seq 1 40); do
  if ! kill -0 "${COORD_PID}" 2>/dev/null; then
    echo "coordinator exited prematurely:" >&2
    cat "${COORD_TMP}/coord.log" >&2
    exit 1
  fi
  if curl -fsS -H "Authorization: Bearer ${COORD_TOK}" "http://${HOST_IP}:${COORD_PORT}/healthz" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.25
done
if [[ "${READY}" -ne 1 ]]; then
  echo "timed out waiting for coordinator /healthz at ${HOST_IP}:${COORD_PORT}:" >&2
  cat "${COORD_TMP}/coord.log" >&2
  exit 1
fi

ssh "${RYZEN_HOST}" "if exist \"${STAGE_WIN}\" rmdir /S /Q \"${STAGE_WIN}\" & mkdir \"${STAGE_WIN}\""
scp -r "${STAGE_LOCAL}/." "${RYZEN_HOST}:${STAGE_SCP}"
ssh "${RYZEN_HOST}" "set \"PATH=%USERPROFILE%\\AppData\\Roaming\\npm\\node_modules\\pnpm\\node_modules\\@pnpm\\exe.win32-x64;D:\\Program Files\\nodejs;C:\\Program Files\\nodejs;%PATH%\" && cd /d \"${STAGE_WIN}\" && node untar.mjs aux.tgz . && cd /d \"${STAGE_WIN}\\auxiliary\" && (pnpm install --offline || pnpm install)"

# Windows-side driver skill check (win_lane_test.go): only passed when the orchestrator names the dir, else the
# test skips. The remote shell is cmd.exe, which does not strip single quotes, so use double quotes.
SKILL_ARGS=""; SKILL_ARGS_TR=""
if [[ -n "${TRELLIS_E2E_WIN_SKILLS_DIR:-}" ]]; then
  SKILL_ARGS=" -WinSkillsDir \"${TRELLIS_E2E_WIN_SKILLS_DIR}\" -DriverSkill \"${TRELLIS_E2E_DRIVER_SKILL:-driver-e2e-app}\""
  SKILL_ARGS_TR=" -WinSkillsDir \\\"${TRELLIS_E2E_WIN_SKILLS_DIR}\\\" -DriverSkill \\\"${TRELLIS_E2E_DRIVER_SKILL:-driver-e2e-app}\\\""
fi

if [[ "${E2E_WIN_SYSTEM:-0}" == "1" ]]; then
  # As SYSTEM via Task Scheduler: launching agent processes as their own OS user (CreateProcessAsUser) needs
  # SeAssignPrimaryTokenPrivilege, which only a LocalSystem context holds. Output goes to a file, polled below.
  ssh "${RYZEN_HOST}" "schtasks /Create /TN TrellisE2E009 /SC ONCE /ST 00:00 /RU SYSTEM /RL HIGHEST /F /TR \"powershell -NoProfile -ExecutionPolicy Bypass -File ${STAGE_WIN}\\scripts\\e2e009.ps1 -StageDir ${STAGE_WIN} -CoordURL http://${HOST_IP}:${COORD_PORT} -Pattern '${PATTERN}' -ChangeHalf ${TRELLIS_E2E_CHANGE_HALF:-1} -TrustModes ${TRELLIS_E2E_TRUST_MODES:-1} -FleetTail ${TRELLIS_E2E_FLEET_TAIL:-1} -UIFlow ${TRELLIS_E2E_UI_FLOW:-1}${SKILL_ARGS_TR}\" && schtasks /Run /TN TrellisE2E009"
else
  ssh "${RYZEN_HOST}" "powershell -NoProfile -ExecutionPolicy Bypass -File ${STAGE_WIN}\\scripts\\e2e009.ps1 -StageDir ${STAGE_WIN} -CoordURL http://${HOST_IP}:${COORD_PORT} -Pattern \"${PATTERN}\" -ChangeHalf ${TRELLIS_E2E_CHANGE_HALF:-1} -TrustModes ${TRELLIS_E2E_TRUST_MODES:-1} -FleetTail ${TRELLIS_E2E_FLEET_TAIL:-1} -UIFlow ${TRELLIS_E2E_UI_FLOW:-1}${SKILL_ARGS}" || true
fi
for _ in $(seq 1 1500); do # up to 50 min (SYSTEM runs are polled; ssh runs have already finished)
  if ssh "${RYZEN_HOST}" "if exist \"${STAGE_WIN}\\done.flag\" (exit 0) else (exit 1)" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

mkdir -p "$(dirname "${LOG_OUT}")"
scp "${RYZEN_HOST}:${STAGE_SCP}/e2e009-windows.txt" "${LOG_OUT}"
cat "${LOG_OUT}"
RC="$(ssh "${RYZEN_HOST}" "type \"${STAGE_WIN}\\exit.code\"" | tr -d '\r\n')"
if [[ "${RC:-1}" != "0" && -s "${COORD_TMP}/coord.log" ]]; then
  echo "--- coordinator log (last 60 lines) ---" >&2
  tail -60 "${COORD_TMP}/coord.log" >&2
fi
exit "${RC:-1}"
