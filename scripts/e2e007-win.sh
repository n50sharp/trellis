#!/usr/bin/env bash
# Runs spec 007 privileged e2e007 suite on Windows host `ryzen` as SYSTEM via Task Scheduler,
# coordinating against a Linux overlord coordinator process running on this machine (or remote).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RYZEN_HOST="${RYZEN_HOST:-ryzen}"
STAGE_WIN='C:\ProgramData\trellis-e2e007-run'
STAGE_SCP='/C:/ProgramData/trellis-e2e007-run'
LOG_OUT="${REPO_ROOT}/docs/e2e007-windows.txt"
DRY=0
PATTERN='^TestS(0[2-9]|1[0-4])_'
COORD_PID=""
COORD_TMP=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry) DRY=1; shift ;;
    --ryzen) RYZEN_HOST="$2"; shift 2 ;;
    --run) PATTERN="$2"; shift 2 ;;
    *) echo "usage: $0 [--dry] [--ryzen host] [--run <go-test-regex>]" >&2; exit 2 ;;
  esac
done

GO_TAGS="$(bash "${REPO_ROOT}/scripts/go-tags.sh" e2e privileged)"

if [[ "${DRY}" -eq 1 ]]; then
  echo "[e2e007-win] DRY RUN (zero ssh, zero keys, zero network):"
  echo "  repo_root:  ${REPO_ROOT}"
  echo "  ryzen_host: ${RYZEN_HOST}"
  echo "  stage_dir:  ${STAGE_WIN}"
  echo "  go_tags:    ${GO_TAGS}"
  echo "  pattern:    ${PATTERN}"
  echo "  would build: GOOS=windows GOARCH=amd64 trellisd.exe, trellis-boot.exe, e2e007.test.exe"
  echo "  would stage: bin/windows-amd64, policy, schema, aux (via untar.mjs), scripts/e2e007.ps1"
  (cd "${REPO_ROOT}/core" && GOOS=windows go vet -tags "${GO_TAGS}" ./e2e/e2e007/)
  echo "[e2e007-win] dry check ok"
  exit 0
fi

cleanup() {
  if [[ -n "${COORD_PID}" ]]; then
    kill "${COORD_PID}" >/dev/null 2>&1 || true
  fi
  if [[ -n "${COORD_TMP}" ]]; then
    rm -rf "${COORD_TMP}"
  fi
  ssh "${RYZEN_HOST}" "schtasks /Delete /TN TrellisE2E007 /F >NUL 2>&1 & rmdir /S /Q \"${STAGE_WIN}\" >NUL 2>&1" || true
}
trap cleanup EXIT

export TRELLIS_E2E_AUTHKEY_FILE="${TRELLIS_E2E_AUTHKEY_FILE:-/etc/trellis/e2e-authkey}"
export TRELLIS_E2E_OVERLORD_AUTHKEY_FILE="${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE:-${TRELLIS_E2E_AUTHKEY_FILE}}"
if [[ ! -s "${TRELLIS_E2E_AUTHKEY_FILE}" ]]; then
  echo "missing or empty TRELLIS_E2E_AUTHKEY_FILE=${TRELLIS_E2E_AUTHKEY_FILE}" >&2
  exit 1
fi

COORD_TMP="$(mktemp -d)"
STAGE_LOCAL="${COORD_TMP}/stage"
mkdir -p "${STAGE_LOCAL}/bin/windows-amd64" "${STAGE_LOCAL}/scripts"

(
  cd "${REPO_ROOT}/core"
  CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -tags "${GO_TAGS}" -o "${COORD_TMP}/trellisd" ./cmd/trellisd
  CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go test -c -tags "${GO_TAGS}" -o "${COORD_TMP}/e2e007-linux.test" ./e2e/e2e007
  CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -tags "${GO_TAGS}" -o "${STAGE_LOCAL}/bin/windows-amd64/trellisd.exe" ./cmd/trellisd
  CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -tags "${GO_TAGS}" -o "${STAGE_LOCAL}/bin/windows-amd64/trellis-boot.exe" ./cmd/trellis-boot
  CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go test -c -tags "${GO_TAGS}" -o "${STAGE_LOCAL}/e2e007.test.exe" ./e2e/e2e007
)

cp -R "${REPO_ROOT}/policy" "${STAGE_LOCAL}/policy"
cp -R "${REPO_ROOT}/schema" "${STAGE_LOCAL}/schema"
cp "${REPO_ROOT}/scripts/e2e007.ps1" "${STAGE_LOCAL}/scripts/e2e007.ps1"
cp "${TRELLIS_E2E_AUTHKEY_FILE}" "${STAGE_LOCAL}/authkey"

# Stage aux (without node_modules) using tar+untar.mjs on Windows so `aux` path is preserved cleanly.
tar --exclude='node_modules' --exclude='.git' -C "${REPO_ROOT}" -czf "${STAGE_LOCAL}/aux.tgz" aux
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

HOST_IP="${TRELLIS_E2E_COORD_HOST:-$(hostname -I | awk '{print $1}')}"
COORD_PORT="${TRELLIS_E2E_COORD_PORT:-41997}"
COORD_TOK="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
printf '%s\n' "${COORD_TOK}" > "${COORD_TMP}/coord-token"
cp "${COORD_TMP}/coord-token" "${STAGE_LOCAL}/coord-token"

TRELLIS_E2E_COORDINATOR=1 \
TRELLIS_E2E_COORD_LISTEN="${HOST_IP}:${COORD_PORT}" \
TRELLIS_E2E_COORD_TOKEN_FILE="${COORD_TMP}/coord-token" \
TRELLIS_E2E_OVERLORD_AUTHKEY_FILE="${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE}" \
TRELLIS_E2E_TRELLISD="${COORD_TMP}/trellisd" \
TRELLIS_E2E_POLICY_DIR="${REPO_ROOT}/policy" \
  "${COORD_TMP}/e2e007-linux.test" > "${COORD_TMP}/coord.log" 2>&1 &
COORD_PID=$!

for _ in $(seq 1 30); do
  if curl -fsS "http://${HOST_IP}:${COORD_PORT}/healthz" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

ssh "${RYZEN_HOST}" "if exist \"${STAGE_WIN}\" rmdir /S /Q \"${STAGE_WIN}\" & mkdir \"${STAGE_WIN}\""
scp -r "${STAGE_LOCAL}/." "${RYZEN_HOST}:${STAGE_SCP}"
ssh "${RYZEN_HOST}" "cd /d \"${STAGE_WIN}\" && node untar.mjs aux.tgz . && cd /d \"${STAGE_WIN}\\aux\" && pnpm install --offline || pnpm install"

ssh "${RYZEN_HOST}" "schtasks /Create /TN TrellisE2E007 /SC ONCE /ST 00:00 /RU SYSTEM /RL HIGHEST /F /TR \"powershell -NoProfile -ExecutionPolicy Bypass -File ${STAGE_WIN}\\scripts\\e2e007.ps1 -StageDir ${STAGE_WIN} -CoordURL http://${HOST_IP}:${COORD_PORT} -Pattern '${PATTERN}'\" && schtasks /Run /TN TrellisE2E007"

for _ in $(seq 1 360); do
  if ssh "${RYZEN_HOST}" "if exist \"${STAGE_WIN}\\done.flag\" exit 0 else exit 1" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

scp "${RYZEN_HOST}:${STAGE_SCP}/e2e007-windows.txt" "${LOG_OUT}"
cat "${LOG_OUT}"
RC="$(ssh "${RYZEN_HOST}" "type \"${STAGE_WIN}\\exit.code\"" | tr -d '\r\n')"
exit "${RC:-1}"
