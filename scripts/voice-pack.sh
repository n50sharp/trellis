#!/usr/bin/env bash
# R77 (v0.11.2): build the voice pack archive the orchestrator installs on each machine.
#   scripts/voice-pack.sh <out.tar.gz> [base-url]
# Fetches every pinned voice file into a temp folder (scripts/fetch-voice.sh verifies size + SHA-256 and keeps only the
# listed files), then tars it. Unpack the result into the machine's voice folder (TRELLIS_VOICE_DIR, else
# <aux state dir>/voice): `tar -xzf voice-pack.tar.gz -C <voice folder>`.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:?usage: voice-pack.sh <out.tar.gz> [base-url]}"
BASE="${2:-}"
tmp="$(mktemp -d)"; trap 'rm -rf "${tmp}"' EXIT
mkdir -p "$(dirname "${OUT}")"
bash "${ROOT}/scripts/fetch-voice.sh" "${tmp}/voice" ${BASE:+"${BASE}"}
part="${OUT}.part-$$"
tar -C "${tmp}/voice" -czf "${part}" . || { rm -f "${part}"; echo "voice-pack: could not write ${OUT}" >&2; exit 1; }
mv "${part}" "${OUT}"
echo "voice pack: $(du -sh "${tmp}/voice" | cut -f1) unpacked, $(du -h "${OUT}" | cut -f1) archive ($(stat -c %s "${OUT}") bytes) at ${OUT}" >&2
