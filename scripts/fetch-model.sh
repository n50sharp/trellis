#!/usr/bin/env bash
# D10 (v0.10.4): fetch the pinned MiniLM embedder files into <dest> and verify size + SHA-256.
#   scripts/fetch-model.sh <dest-dir> [base-url]
# The pins (relative path, size, sha256, URL) come from auxiliary/packages/memory/src/model-files.ts (`manifest`).
# Files already present and verified are kept. Exits non-zero (and leaves no partial file) when any file cannot be
# fetched or fails verification: the release build must not ship without the model.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${1:?usage: fetch-model.sh <dest-dir> [base-url]}"
BASE="${2:-${TRELLIS_MODEL_BASE_URL:-https://huggingface.co}}"
fail() { echo "fetch-model: $*" >&2; exit 1; }
command -v node >/dev/null || fail "node is required"
command -v sha256sum >/dev/null || fail "sha256sum is required"
manifest="$(node "${ROOT}/auxiliary/packages/memory/src/model-files.ts" manifest "${BASE}")" || fail "cannot read the model pins"
[[ -n "${manifest}" ]] || fail "the model pin list is empty"
while IFS=$'\t' read -r rel size sha url; do
  [[ -n "${rel}" ]] || continue
  f="${DEST}/${rel}"
  if [[ -f "${f}" && "$(stat -c %s "${f}")" == "${size}" && "$(sha256sum "${f}" | cut -d' ' -f1)" == "${sha}" ]]; then continue; fi
  mkdir -p "$(dirname "${f}")"
  part="${f}.part-$$"
  echo "fetch-model: fetching ${url}" >&2
  command -v curl >/dev/null || fail "curl is required"
  curl -fsSL --retry 2 -o "${part}" "${url}" || { rm -f "${part}"; fail "could not fetch ${url}"; }
  if [[ "$(stat -c %s "${part}")" != "${size}" || "$(sha256sum "${part}" | cut -d' ' -f1)" != "${sha}" ]]; then
    rm -f "${part}"; fail "${rel} failed verification (expected sha256 ${sha}, ${size} bytes)"
  fi
  mv "${part}" "${f}"
done <<< "${manifest}"
echo "fetch-model: model verified in ${DEST}" >&2
