#!/usr/bin/env bash
# Stage the spec-006 acceptance bundle onto Ryzen (Windows 11), start a live Linux overlord
# coordinator for cross-host tests, run scripts/e2e006.ps1 AS LocalSystem via schtasks,
# capture docs/e2e006-windows.txt, and clean up.
# Flags: --dry | --dry-run
set -euo pipefail

DRY="${TRELLIS_E2E_DRY:-0}"
for arg in "$@"; do
  case "$arg" in
    --dry|--dry-run) DRY=1 ;;
    -h|--help)
      sed -n '2,6p' "$0"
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
WIN_HOST="${TRELLIS_WIN_HOST:-ryzen}"
BIN_DIR="${ROOT}/bin/windows-amd64"
AUTHKEY_FILE="${TRELLIS_E2E_AUTHKEY_FILE:-${HOME}/.config/trellis-e2e/authkey}"
OVERLORD_KEY_FILE="${TRELLIS_E2E_OVERLORD_AUTHKEY_FILE:-${HOME}/.config/trellis-e2e/authkey-overlord}"

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) LINUX_GOARCH="amd64" ;;
  aarch64|arm64) LINUX_GOARCH="arm64" ;;
  *) echo "unsupported arch ${ARCH}" >&2; exit 1 ;;
esac
LINUX_BIN_DIR="${ROOT}/bin/linux-${LINUX_GOARCH}"

if [[ "${DRY}" == "1" ]]; then
  echo "[dry-run] win_host=${WIN_HOST}"
  echo "[dry-run] authkey_file=${AUTHKEY_FILE}"
  echo "[dry-run] overlord_authkey_file=${OVERLORD_KEY_FILE}"
  echo "[dry-run] build_linux: (cd ${ROOT}/core && CGO_ENABLED=0 go build -tags ${GO_TAGS} -o ${LINUX_BIN_DIR}/ ./cmd/trellisd && CGO_ENABLED=0 go test -c -tags ${E2E_TAGS} -o ${LINUX_BIN_DIR}/e2e006.test ./e2e/e2e006)"
  echo "[dry-run] build_windows: (cd ${ROOT}/core && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -tags ${GO_TAGS} -o ${BIN_DIR}/ ./cmd/trellisd && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go test -c -tags ${E2E_TAGS} -o ${BIN_DIR}/e2e006.test.exe ./e2e/e2e006)"
  echo "[dry-run] start Linux overlord coordinator (TRELLIS_E2E_COORDINATOR=1)"
  echo "[dry-run] stage bin/windows-amd64 policy scripts schema + authkey_file + coord token -> ${WIN_HOST}:C:\\ProgramData\\trellis-e2e006-run"
  echo "[dry-run] run scripts\\e2e006.ps1 as SYSTEM with TRELLIS_E2E_ROLE=minion and TRELLIS_E2E_TEST_EXE=C:\\ProgramData\\trellis-e2e006-run\\bin\\windows-amd64\\e2e006.test.exe"
  echo "[dry-run] capture docs/e2e006-windows.txt and clean up"
  exit 0
fi

for kv in "TRELLIS_E2E_AUTHKEY_FILE:${AUTHKEY_FILE}" "TRELLIS_E2E_OVERLORD_AUTHKEY_FILE:${OVERLORD_KEY_FILE}"; do
  var="${kv%%:*}"
  path="${kv#*:}"
  if [[ ! -s "${path}" ]]; then
    echo "${var} missing or empty at ${path}" >&2
    exit 1
  fi
done

mkdir -p "${BIN_DIR}" "${LINUX_BIN_DIR}"
(cd "${ROOT}/core" && CGO_ENABLED=0 go build -tags "${GO_TAGS}" -o "${LINUX_BIN_DIR}/" ./cmd/trellisd)
(cd "${ROOT}/core" && CGO_ENABLED=0 go test -c -tags "${E2E_TAGS}" -o "${LINUX_BIN_DIR}/e2e006.test" ./e2e/e2e006)
(cd "${ROOT}/core" && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -tags "${GO_TAGS}" -o "${BIN_DIR}/" ./cmd/trellisd)
(cd "${ROOT}/core" && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go test -c -tags "${E2E_TAGS}" -o "${BIN_DIR}/e2e006.test.exe" ./e2e/e2e006)

K="$(mktemp -d)"
COORD_PID=""
cleanup() {
  if [[ -n "${COORD_PID}" ]]; then
    kill -INT "${COORD_PID}" 2>/dev/null || true
    wait "${COORD_PID}" 2>/dev/null || true
  fi
  rm -rf "${K}"
}
trap cleanup EXIT

# The coordinator drives trellisd's admin endpoint, which only root may use. When this script runs as a normal
# user, start the coordinator as root elsewhere (for example inside a throwaway LXD container with a proxy device
# forwarding its port) and pass TRELLIS_E2E_COORD_URL (reachable from the Windows host) plus
# TRELLIS_E2E_COORD_TOKEN_FILE; the script then skips launching its own coordinator.
if [[ -n "${TRELLIS_E2E_COORD_URL:-}" ]]; then
  if [[ ! -s "${TRELLIS_E2E_COORD_TOKEN_FILE:-}" ]]; then
    echo "TRELLIS_E2E_COORD_URL set but TRELLIS_E2E_COORD_TOKEN_FILE missing or empty" >&2
    exit 1
  fi
  cp "${TRELLIS_E2E_COORD_TOKEN_FILE}" "${K}/coord.token"
  chmod 600 "${K}/coord.token"
  COORD_URL="${TRELLIS_E2E_COORD_URL}"
else
  # Generate per-run random bearer token for the Linux overlord coordinator.
  python3 -c 'import secrets; print(secrets.token_hex(32))' > "${K}/coord.token"
  chmod 600 "${K}/coord.token"

  # Determine Linux host IP reachable by ryzen.
  COORD_HOST="${TRELLIS_E2E_COORD_HOST:-}"
  if [[ -z "${COORD_HOST}" ]]; then
    WIN_IP="$(ssh -G "${WIN_HOST}" | awk '/^hostname / {print $2; exit}')"
    COORD_HOST="$(ip route get "${WIN_IP}" | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}')"
  fi
  if [[ -z "${COORD_HOST}" ]]; then
    echo "could not determine local IP reachable from ${WIN_HOST}; set TRELLIS_E2E_COORD_HOST" >&2
    exit 1
  fi

  TRELLIS_E2E_COORDINATOR=1 \
  TRELLIS_E2E_COORD_LISTEN="0.0.0.0:0" \
  TRELLIS_E2E_COORD_TOKEN_FILE="${K}/coord.token" \
  TRELLIS_E2E_OVERLORD_AUTHKEY_FILE="${OVERLORD_KEY_FILE}" \
  TRELLIS_E2E_TRELLISD_BIN="${LINUX_BIN_DIR}/trellisd" \
  TRELLIS_E2E_REPO_ROOT="${ROOT}" \
    "${LINUX_BIN_DIR}/e2e006.test" > "${K}/coord.log" 2>&1 &
  COORD_PID=$!

  COORD_ADDR=""
  for _ in $(seq 1 60); do
    if ! kill -0 "${COORD_PID}" 2>/dev/null; then
      cat "${K}/coord.log" >&2
      exit 1
    fi
    if grep -q '^READY ' "${K}/coord.log" 2>/dev/null; then
      COORD_ADDR="$(awk '/^READY / {print $2; exit}' "${K}/coord.log")"
      break
    fi
    sleep 0.25
  done
  if [[ -z "${COORD_ADDR}" ]]; then
    echo "timed out waiting for Linux coordinator READY" >&2
    cat "${K}/coord.log" >&2
    exit 1
  fi
  COORD_PORT="${COORD_ADDR##*:}"
  COORD_URL="http://${COORD_HOST}:${COORD_PORT}"
fi

tar -C "${ROOT}" -czf "${K}/e2e006-win.tar.gz" \
  bin/windows-amd64 policy scripts schema

cat > "${K}/untar.mjs" <<'J'
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const [, , tgzPath, outDir] = process.argv;
const buf = zlib.gunzipSync(fs.readFileSync(tgzPath));
let off = 0;
let longName = null;
while (off + 512 <= buf.length) {
  const hdr = buf.subarray(off, off + 512);
  off += 512;
  if (hdr.every((b) => b === 0)) break;
  const rawName = hdr.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
  const prefix = hdr.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
  const sizeStr = hdr.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
  const size = sizeStr ? parseInt(sizeStr, 8) : 0;
  const type = String.fromCharCode(hdr[156]);
  const data = buf.subarray(off, off + size);
  off += Math.ceil(size / 512) * 512;
  if (type === "L") {
    longName = data.toString("utf8").replace(/\0+$/, "");
    continue;
  }
  const name = longName ?? (prefix ? `${prefix}/${rawName}` : rawName);
  longName = null;
  if (!name || type === "x" || type === "g") continue;
  const rel = name.replace(/^\.\//, "");
  if (!rel || rel.includes("..")) continue;
  const target = path.join(outDir, ...rel.split("/"));
  if (type === "5" || rel.endsWith("/")) {
    fs.mkdirSync(target, { recursive: true });
  } else if (type === "0" || type === "\0") {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}
J

cat > "${K}/run.cmd" <<C
@echo off
set PATH=D:\Program Files\nodejs;%PATH%
set TRELLIS_E2E_ROLE=minion
set TRELLIS_E2E_AUTHKEY_FILE=C:\ProgramData\trellis-e2e006-run\authkey
set TRELLIS_E2E_COORD_URL=${COORD_URL}
set TRELLIS_E2E_COORD_TOKEN_FILE=C:\ProgramData\trellis-e2e006-run\coord.token
set TRELLIS_E2E_TEST_EXE=C:\ProgramData\trellis-e2e006-run\bin\windows-amd64\e2e006.test.exe
cd /d C:\ProgramData\trellis-e2e006-run
powershell -NoProfile -ExecutionPolicy Bypass -File C:\ProgramData\trellis-e2e006-run\scripts\e2e006.ps1 > C:\ProgramData\trellis-e2e006-run\run.txt 2>&1
echo E2E006_WIN_EXIT %ERRORLEVEL% >> C:\ProgramData\trellis-e2e006-run\run.txt
echo done > C:\ProgramData\trellis-e2e006-run\exit.txt
C

cat > "${K}/go.ps1" <<'S'
$ErrorActionPreference = 'Stop'
$d = 'C:\ProgramData\trellis-e2e006-run'
if (Test-Path $d) { Remove-Item -Recurse -Force $d }
New-Item -ItemType Directory -Force -Path $d | Out-Null
try {
  $nodeExe = 'D:\Program Files\nodejs\node.exe'
  & $nodeExe "$env:USERPROFILE\e2e006-untar.mjs" "$env:USERPROFILE\e2e006-win.tar.gz" $d
  if ($LASTEXITCODE -ne 0) { throw "untar failed ($LASTEXITCODE)" }
  Copy-Item -Force "$env:USERPROFILE\e2e006-run.cmd" "$d\run.cmd"
  Copy-Item -Force "$env:USERPROFILE\e2e006-authkey" "$d\authkey"
  Copy-Item -Force "$env:USERPROFILE\e2e006-coord.token" "$d\coord.token"

  & icacls $d /inheritance:r /grant "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" /Q | Out-Null

  & schtasks /create /f /tn trellis-e2e006-sys /ru SYSTEM /sc once /st 23:59 /tr "$d\run.cmd" | Out-Null
  & schtasks /run /tn trellis-e2e006-sys | Out-Null

  $done = $false
  for ($i = 0; $i -lt 1500; $i++) {
    if (Test-Path "$d\exit.txt") { $done = $true; break }
    Start-Sleep 1
  }
  if (-not $done) { throw "timed out waiting for trellis-e2e006-sys LocalSystem task" }

  Get-Content "$d\run.txt"
} finally {
  $ErrorActionPreference = 'Continue'
  & schtasks /delete /f /tn trellis-e2e006-sys 2>$null | Out-Null
  Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue
  Remove-Item "$env:USERPROFILE\e2e006-win.tar.gz" -ErrorAction SilentlyContinue
  Remove-Item "$env:USERPROFILE\e2e006-untar.mjs" -ErrorAction SilentlyContinue
  Remove-Item "$env:USERPROFILE\e2e006-run.cmd" -ErrorAction SilentlyContinue
  Remove-Item "$env:USERPROFILE\e2e006-authkey" -ErrorAction SilentlyContinue
  Remove-Item "$env:USERPROFILE\e2e006-coord.token" -ErrorAction SilentlyContinue
}
S

scp -q "${K}/e2e006-win.tar.gz" "${WIN_HOST}:e2e006-win.tar.gz"
scp -q "${K}/untar.mjs" "${WIN_HOST}:e2e006-untar.mjs"
scp -q "${K}/run.cmd" "${WIN_HOST}:e2e006-run.cmd"
scp -q "${K}/go.ps1" "${WIN_HOST}:e2e006-go.ps1"
scp -q "${AUTHKEY_FILE}" "${WIN_HOST}:e2e006-authkey"
scp -q "${K}/coord.token" "${WIN_HOST}:e2e006-coord.token"

mkdir -p "${ROOT}/docs"
OUT="${ROOT}/docs/e2e006-windows.txt"
set +e
timeout 1800 ssh "${WIN_HOST}" "powershell -NoProfile -ExecutionPolicy Bypass -File C:\\Users\\ngomc\\e2e006-go.ps1" 2>&1 \
  | grep -v -E "post-quantum|store now|server may need|^\*\*" \
  | tr -d '\r' \
  | tee "${OUT}"
rc=${PIPESTATUS[0]}
set -e
ssh "${WIN_HOST}" "del %USERPROFILE%\\e2e006-go.ps1" 2>/dev/null || true
if grep -q "E2E006_WIN_EXIT 0" "${OUT}"; then
  exit 0
fi
exit "${rc:-1}"
