#!/usr/bin/env bash
# Launch a throwaway Ubuntu 24.04 LXD system container, run scripts/e2e005.sh as root inside it,
# capture docs/e2e005-linux.txt back to the repo, and delete the container.
# Flags: --dry | --dry-run
set -euo pipefail

DRY="${TRELLIS_E2E_DRY:-0}"
for arg in "$@"; do
  case "$arg" in
    --dry|--dry-run) DRY=1 ;;
    -h|--help)
      sed -n '2,5p' "$0"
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
NAME="trellis-e2e005-$$"

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) GOARCH="amd64"; LIBDIR="/usr/lib/x86_64-linux-gnu" ;;
  aarch64|arm64) GOARCH="arm64"; LIBDIR="/usr/lib/aarch64-linux-gnu" ;;
  *) echo "unsupported arch ${ARCH}" >&2; exit 1 ;;
esac
BIN_DIR="${ROOT}/bin/linux-${GOARCH}"

if [[ "${DRY}" == "1" ]]; then
  echo "[dry-run] container=${NAME} arch=${GOARCH}"
  echo "[dry-run] build: (cd ${ROOT}/core && CGO_ENABLED=0 go build -tags ${GO_TAGS} -o ${BIN_DIR}/ ./cmd/trellisd ./cmd/trellis-boot && CGO_ENABLED=0 go test -c -tags ${E2E_TAGS} -o ${BIN_DIR}/e2e005.test ./e2e/e2e005)"
  echo "[dry-run] lxc launch -q ubuntu:24.04 ${NAME}"
  echo "[dry-run] lxc exec ${NAME} -- env TRELLIS_E2E_TEST_BIN=/root/trellis/bin/linux-${GOARCH}/e2e005.test bash /root/trellis/scripts/e2e005.sh"
  exit 0
fi

trap 'lxc delete -f "$NAME" >/dev/null 2>&1 || true' EXIT

mkdir -p "${BIN_DIR}"
if [[ ! -x "${BIN_DIR}/trellisd" || ! -x "${BIN_DIR}/trellis-boot" ]]; then
  (cd "${ROOT}/core" && CGO_ENABLED=0 go build -tags "${GO_TAGS}" -o "${BIN_DIR}/" ./cmd/trellisd ./cmd/trellis-boot)
fi
(cd "${ROOT}/core" && CGO_ENABLED=0 go test -c -tags "${E2E_TAGS}" -o "${BIN_DIR}/e2e005.test" ./e2e/e2e005)
if [[ ! -d "${ROOT}/auxiliary/node_modules/.pnpm" ]]; then
  (cd "${ROOT}/auxiliary" && pnpm install --frozen-lockfile --offline)
fi

lxc launch -q ubuntu:24.04 "$NAME"
for _ in $(seq 1 30); do
  lxc exec "$NAME" -- true 2>/dev/null && break
  sleep 1
done

NODE_BIN="$(readlink -f "$(command -v node)")"
lxc file push -q "$NODE_BIN" "$NAME/usr/local/bin/node"
LA="$(ldd "$NODE_BIN" | awk '/libatomic/ {print $3}')"
[ -n "$LA" ] && lxc file push -q "$LA" "$NAME${LIBDIR}/libatomic.so.1"

lxc exec "$NAME" -- mkdir -p /root/trellis
tar -C "${ROOT}" -cf - "bin/linux-${GOARCH}" policy scripts auxiliary schema | lxc exec "$NAME" -- tar -C /root/trellis -xf -

set +e
lxc exec "$NAME" -- env TRELLIS_E2E_TEST_BIN="/root/trellis/bin/linux-${GOARCH}/e2e005.test" bash /root/trellis/scripts/e2e005.sh
rc=$?
set -e

mkdir -p "${ROOT}/docs"
lxc file pull -q "$NAME/root/trellis/docs/e2e005-linux.txt" "${ROOT}/docs/e2e005-linux.txt" 2>/dev/null || true
exit "$rc"
