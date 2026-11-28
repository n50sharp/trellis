#!/usr/bin/env bash
# T079: Linux .deb, spec 007 design decision 15 (packaging) and story E24-S02.
#
#   packaging/linux/build-deb.sh <dist-dir> <arch> [--out dir]
#
# <dist-dir> is a scripts/release.sh output (VERSION, linux-<arch>/, policy/). Writes
# trellis_<version>_<arch>.deb (into --out, default the current directory) holding
#   /opt/trellis/bin/trellisd, trellis-boot (+ their .sig.json when the release is signed)
#   /etc/trellis/policy/...            the policy bundle
#   /lib/systemd/system/trellis-boot.service
# The postinst enables the unit and starts it only once /etc/trellis/core.toml exists (the installer writes it);
# the prerm stops and disables it. Maintainer scripts make no network call.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
die() { echo "build-deb: $*" >&2; exit 1; }
usage() { echo "usage: packaging/linux/build-deb.sh <dist-dir> <arch> [--out dir]" >&2; exit 2; }

DIST=""
ARCH=""
OUT="."
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) [[ $# -ge 2 ]] || usage; OUT="$2"; shift 2 ;;
    -*) usage ;;
    *) if [[ -z "${DIST}" ]]; then DIST="$1"; elif [[ -z "${ARCH}" ]]; then ARCH="$1"; else usage; fi; shift ;;
  esac
done
[[ -n "${DIST}" && -n "${ARCH}" ]] || usage
case "${ARCH}" in amd64|arm64) ;; *) die "unsupported arch '${ARCH}' (amd64 or arm64)" ;; esac
command -v dpkg-deb >/dev/null || die "dpkg-deb not found"

[[ -f "${DIST}/VERSION" ]] || die "${DIST}/VERSION missing (not a release.sh output?)"
VERSION="$(tr -d '[:space:]' < "${DIST}/VERSION")"
DEB_VERSION="${VERSION#v}"
[[ "${DEB_VERSION}" =~ ^[0-9][A-Za-z0-9.+~-]*$ ]] || die "version '${VERSION}' is not a Debian version"
BIN="${DIST}/linux-${ARCH}"
for b in trellisd trellis-boot; do
  [[ -f "${BIN}/${b}" ]] || die "${BIN}/${b} missing"
done
[[ -d "${DIST}/policy" ]] || die "${DIST}/policy missing"

mkdir -p "${OUT}"
OUT="$(cd "${OUT}" && pwd)"
STAGE="$(mktemp -d)"
trap 'rm -rf "${STAGE}"' EXIT
umask 022
chmod 0755 "${STAGE}"

install -d "${STAGE}/DEBIAN" "${STAGE}/opt/trellis/bin" "${STAGE}/etc/trellis" "${STAGE}/lib/systemd/system"
# trellis-priv (R33 card 4a, the optional admin helper) is shipped when built; install.sh --isolation needs it.
for b in trellisd trellis-boot trellis-priv; do
  [[ -f "${BIN}/${b}" ]] || continue
  install -m 0755 "${BIN}/${b}" "${STAGE}/opt/trellis/bin/${b}"
  if [[ -f "${BIN}/${b}.sig.json" ]]; then
    install -m 0644 "${BIN}/${b}.sig.json" "${STAGE}/opt/trellis/bin/${b}.sig.json"
  fi
done
cp -R "${DIST}/policy" "${STAGE}/etc/trellis/policy"
find "${STAGE}/etc/trellis/policy" -type d -exec chmod 0755 {} + -o -type f -exec chmod 0644 {} +
install -m 0644 "${HERE}/trellis-boot.service" "${STAGE}/lib/systemd/system/trellis-boot.service"

SIZE_KB="$(du -sk --exclude=DEBIAN "${STAGE}" | cut -f1)"
cat > "${STAGE}/DEBIAN/control" <<EOF
Package: trellis
Version: ${DEB_VERSION}
Architecture: ${ARCH}
Maintainer: Trellis Harness <trellis@localhost>
Installed-Size: ${SIZE_KB}
Section: admin
Priority: optional
Description: Trellis Harness core (trellisd) and boot shim
 The Trellis core daemon, the trellis-boot supervisor, the policy bundle and
 the trellis-boot systemd unit. The unit is enabled on install and starts once
 /etc/trellis/core.toml exists.
EOF

install -m 0755 "${HERE}/postinst" "${STAGE}/DEBIAN/postinst"
install -m 0755 "${HERE}/prerm" "${STAGE}/DEBIAN/prerm"
install -m 0755 "${HERE}/postrm" "${STAGE}/DEBIAN/postrm"

DEB="${OUT}/trellis_${DEB_VERSION}_${ARCH}.deb"
# Reproducible package: every staged file gets the same timestamp (SOURCE_DATE_EPOCH, else the last commit time),
# so two builds of one commit are byte-identical and their SHA-256 in SHA256SUMS does not depend on the clock.
if [ -z "${SOURCE_DATE_EPOCH:-}" ]; then
  SOURCE_DATE_EPOCH="$(git -C "${HERE}" log -1 --format=%ct 2>/dev/null || echo 0)"
fi
export SOURCE_DATE_EPOCH
find "${STAGE}" -exec touch -h -d "@${SOURCE_DATE_EPOCH}" {} +
dpkg-deb --root-owner-group -Zxz --build "${STAGE}" "${DEB}" >/dev/null
echo "${DEB}"
