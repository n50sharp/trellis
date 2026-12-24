#!/usr/bin/env bash
# Launch a throwaway Ubuntu 24.04 LXD system container, run scripts/e2e004.sh as root inside it,
# capture docs/e2e004-linux.txt back to the repo, and delete the container.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GO_TAGS="$(bash "${ROOT}/scripts/go-tags.sh")"
NAME="trellis-e2e004-$$"
trap 'lxc delete -f "$NAME" >/dev/null 2>&1 || true' EXIT

ARCH="$(uname -m)"
case "${ARCH}" in
  x86_64|amd64) GOARCH="amd64"; LIBDIR="/usr/lib/x86_64-linux-gnu" ;;
  aarch64|arm64) GOARCH="arm64"; LIBDIR="/usr/lib/aarch64-linux-gnu" ;;
  *) echo "unsupported arch ${ARCH}" >&2; exit 1 ;;
esac

if [[ ! -x "${ROOT}/bin/linux-${GOARCH}/trellisd" || ! -x "${ROOT}/bin/linux-${GOARCH}/trellis-boot" ]]; then
  (cd "${ROOT}/core" && CGO_ENABLED=0 go build -tags "${GO_TAGS}" -o "${ROOT}/bin/linux-${GOARCH}/" ./cmd/trellisd ./cmd/trellis-boot)
fi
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
tar -C "${ROOT}" -cf - "bin/linux-${GOARCH}" policy scripts auxiliary | lxc exec "$NAME" -- tar -C /root/trellis -xf -

set +e
lxc exec "$NAME" -- bash /root/trellis/scripts/e2e004.sh
rc=$?
set -e

mkdir -p "${ROOT}/docs"
lxc file pull -q "$NAME/root/trellis/docs/e2e004-linux.txt" "${ROOT}/docs/e2e004-linux.txt" 2>/dev/null || true
exit "$rc"
