#!/usr/bin/env bash
# Run the Linux privileged test suites (build tag `privileged`) as root inside a throwaway
# LXD container, then delete it. Nothing privileged runs on the host.
# Needs: LXD installed and the caller in the `lxd` group. This host has no KVM, so it is a
# system container (unprivileged LXD container, root inside, cgroup2 delegated), not a VM.
# Usage: scripts/priv-linux.sh [pkg ...]   (default: every package with a privileged test)
set -euo pipefail
cd "$(dirname "$0")/../core"
PRIV_TAGS="$(bash ../scripts/go-tags.sh privileged)"
NAME="trellis-test-priv-$$"
OUT="$(mktemp -d)"
trap 'lxc delete -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$OUT"' EXIT

if [ $# -eq 0 ]; then
  mapfile -t PKGS < <(grep -rl --include='*_test.go' '^//go:build.*privileged' . | grep -v windows | xargs -n1 dirname | sort -u)
else
  PKGS=("$@")
fi

lxc launch -q ubuntu:24.04 "$NAME"
for i in $(seq 1 30); do lxc exec "$NAME" -- true 2>/dev/null && break; sleep 1; done
# Agent launch tests need node; the stock image has none. Push the host binary and the one lib it lacks.
if NODE_BIN="$(readlink -f "$(command -v node 2>/dev/null)")" && [ -x "$NODE_BIN" ]; then
  lxc file push -q "$NODE_BIN" "$NAME/usr/local/bin/node"
  LA="$(ldd "$NODE_BIN" | awk '/libatomic/ {print $3}')"
  [ -n "$LA" ] && lxc file push -q "$LA" "$NAME/usr/lib/x86_64-linux-gnu/libatomic.so.1"
fi

rc=0
for p in "${PKGS[@]}"; do
  n="$(echo "${p#./}" | tr / _)"
  go test -tags "${PRIV_TAGS}" -c -o "$OUT/$n.test" "$p"
  lxc exec "$NAME" -- mkdir -p "/root/$n"
  lxc file push -q "$OUT/$n.test" "$NAME/root/$n/"
  if [ -d "$p/testdata" ]; then
    tar -C "$p" -cf - testdata | lxc exec "$NAME" -- tar -C "/root/$n" -xf -
  fi
  echo "== $p"
  if ! lxc exec "$NAME" --cwd "/root/$n" -- "./$n.test" -test.count=1 -test.v -test.run Privileged \
      | grep -E '^(--- |PASS|FAIL|ok)'; then rc=1; fi
done
[ $rc -eq 0 ] && echo "PRIV LINUX OK" || echo "PRIV LINUX FAIL"
exit $rc
