#!/usr/bin/env bash
# Full CI gate for Trellis Harness (docs/spec/05-design.md section 9, .specify/memory/constitution.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GO_TAGS="$(bash "${ROOT}/scripts/go-tags.sh")"
cd "${ROOT}"

unformatted="$(gofmt -l core)"
if [[ -n "${unformatted}" ]]; then
  echo "gofmt -l produced non-empty output:" >&2
  echo "${unformatted}" >&2
  exit 1
fi

(
  cd "${ROOT}/core"
  go vet -tags "${GO_TAGS}" ./...
  go test -tags "${GO_TAGS}" ./...
  GOOS=windows GOARCH=amd64 go vet -tags "${GO_TAGS}" ./...
)

VERSION="$(git describe --always --dirty)"
COMMIT="$(git rev-parse --short HEAD)"
LDFLAGS="-X trellis.dev/core/internal/version.Version=${VERSION} -X trellis.dev/core/internal/version.Commit=${COMMIT}"

targets=(
  "linux/amd64"
  "linux/arm64"
  "windows/amd64"
)

for target in "${targets[@]}"; do
  os="${target%/*}"
  arch="${target#*/}"
  out_dir="${ROOT}/bin/${os}-${arch}"
  mkdir -p "${out_dir}"
  (
    cd "${ROOT}/core"
    CGO_ENABLED=0 GOOS="${os}" GOARCH="${arch}" go build -tags "${GO_TAGS}" -ldflags "${LDFLAGS}" -o "${out_dir}/" ./cmd/trellisd ./cmd/trellis-boot ./cmd/trellis-priv
  )
done

# T073 (spec 006 scenario 8): a release trellisd must be built without Tailscale's PeerAPI server, or every
# minion opens a random tailnet port. Fail if the build settings do not record the tag.
for bin in "${ROOT}/bin/linux-amd64/trellisd" "${ROOT}/bin/linux-arm64/trellisd" "${ROOT}/bin/windows-amd64/trellisd.exe"; do
  bash "${ROOT}/scripts/check-go-tags.sh" "${bin}"
done

ver_out="$("${ROOT}/bin/linux-amd64/trellisd" version)"
want_out="trellisd ${VERSION} (${COMMIT}) linux/amd64"
if [[ "${ver_out}" != "${want_out}" ]]; then
  echo "unexpected trellisd version output: got '${ver_out}', want '${want_out}'" >&2
  exit 1
fi
echo "${ver_out}"

boot_out="$("${ROOT}/bin/linux-amd64/trellis-boot" version)"
want_boot="trellis-boot ${VERSION} (${COMMIT}) linux/amd64"
if [[ "${boot_out}" != "${want_boot}" ]]; then
  echo "unexpected trellis-boot version output: got '${boot_out}', want '${want_boot}'" >&2
  exit 1
fi
echo "${boot_out}"

# R33 card 4b: the optional admin helper is built and shipped on every target.
for bin in "${ROOT}/bin/linux-amd64/trellis-priv" "${ROOT}/bin/linux-arm64/trellis-priv" "${ROOT}/bin/windows-amd64/trellis-priv.exe"; do
  [[ -f "${bin}" ]] || { echo "trellis-priv missing: ${bin}" >&2; exit 1; }
done
priv_out="$("${ROOT}/bin/linux-amd64/trellis-priv" version)"
case "${priv_out}" in "trellis-priv ${VERSION} (${COMMIT}) linux/amd64 protocol "*) ;; *) echo "unexpected trellis-priv version output: '${priv_out}'" >&2; exit 1 ;; esac
echo "${priv_out}"

CORE_SIZE_USE_EXISTING_BIN=1 bash "${ROOT}/scripts/core_size.sh"
python3 "${ROOT}/scripts/api_compat.py"
# Includes test_mask_parity.py (v1.2.0 N8): the pane and browser-ext secret-masking tables must stay equal.
python3 -m unittest discover -s "${ROOT}/scripts" -p "test_*.py"

(
  cd "${ROOT}/auxiliary"
  pnpm install --frozen-lockfile
  pnpm -r test
  node --test scripts/needle.test.mts scripts/sign-artifact.test.mts
)

echo "CI OK"
