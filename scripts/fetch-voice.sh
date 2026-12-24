#!/usr/bin/env bash
# R77 (v0.11.2): fetch the pinned voice pack (sherpa-onnx engine, SenseVoice, vad-web, onnxruntime-web; R90: no Kokoro speaking model) into <dest>.
#   scripts/fetch-voice.sh <dest-dir> [base-url]
# The pins (group, relative path, size, sha256, url, archive kind, kept files) come from
# auxiliary/packages/mission/src/voice/assets.ts (`manifest`). Like fetch-model.sh: every download is checked for size and
# SHA-256 before it is used, downloads go to .dl-<pid> (never into the result folder), and a failure leaves no partial file.
# An archive pin is unpacked with tar and ONLY its listed files are kept, in <dest>/<relPath>/, plus a .voice-pin marker
# (`<sha256> <size>` of the archive) so a later run (and voiceStatus) knows the folder is from this pin.
# With a base-url each pin is fetched from <base-url>/<file name of its url> (a mirror, or file:// fixtures in tests).
# TRELLIS_VOICE_GROUPS=<g1,g2> fetches only the pins of those groups (the release takes `web` for the browser add-on).
# TRELLIS_VOICE_MANIFEST=<file> replaces the pin list (tests only).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${1:?usage: fetch-voice.sh <dest-dir> [base-url]}"
BASE="${2:-${TRELLIS_VOICE_BASE_URL:-}}"
fail() { echo "fetch-voice: $*" >&2; exit 1; }
command -v sha256sum >/dev/null || fail "sha256sum is required"
command -v curl >/dev/null || fail "curl is required"
if [[ -n "${TRELLIS_VOICE_MANIFEST:-}" ]]; then
  manifest="$(cat "${TRELLIS_VOICE_MANIFEST}")" || fail "cannot read ${TRELLIS_VOICE_MANIFEST}"
  if [[ -n "${BASE}" ]]; then  # same rule as `assets.ts manifest <base-url>`: <base-url>/<file name of the url>
    manifest="$(awk -F'\t' -v OFS='\t' -v b="${BASE%/}" '{n=split($5,p,"/"); $5=b "/" p[n]; print}' <<< "${manifest}")"
  fi
else
  command -v node >/dev/null || fail "node is required"
  manifest="$(node "${ROOT}/auxiliary/packages/mission/src/voice/assets.ts" manifest ${BASE:+"${BASE}"})" || fail "cannot read the voice pins"
fi
[[ -n "${manifest}" ]] || fail "the voice pin list is empty"

mkdir -p "${DEST}"
DL="${DEST}/.dl-$$"; UNP="${DEST}/.unpack-$$"
trap 'rm -rf "${DL}" "${UNP}"' EXIT

sha_of() { sha256sum "$1" | cut -d' ' -f1; }
size_of() { stat -c %s "$1"; }

# download <url> <size> <sha> <label> <out>: fetch, verify, leave nothing on failure
download() {
  local url="$1" size="$2" sha="$3" label="$4" out="$5"
  mkdir -p "$(dirname "${out}")"
  echo "fetch-voice: fetching ${url}" >&2
  curl -fsSL --retry 2 --connect-timeout 20 -o "${out}" "${url}" || { rm -f "${out}"; fail "could not fetch ${url}"; }
  if [[ "$(size_of "${out}")" != "${size}" || "$(sha_of "${out}")" != "${sha}" ]]; then
    rm -f "${out}"; fail "${label} failed verification (expected sha256 ${sha}, ${size} bytes)"
  fi
}

# an archive folder is already good when its marker is this pin and every kept path is there
archive_ok() {
  local target="$1" size="$2" sha="$3" keep="$4" k
  [[ -f "${target}/.voice-pin" && "$(cat "${target}/.voice-pin")" == "${sha} ${size}" ]] || return 1
  IFS=',' read -ra ks <<< "${keep}"
  for k in "${ks[@]}"; do
    [[ -e "${target}/${k%/}" ]] || return 1
  done
}

while IFS=$'\t' read -r group rel size sha url kind keep; do
  [[ -n "${group}" ]] || continue
  [[ -z "${TRELLIS_VOICE_GROUPS:-}" || ",${TRELLIS_VOICE_GROUPS}," == *",${group},"* ]] || continue
  if [[ "${kind}" == "-" ]]; then
    f="${DEST}/${rel}"
    if [[ -f "${f}" && "$(size_of "${f}")" == "${size}" && "$(sha_of "${f}")" == "${sha}" ]]; then continue; fi
    part="${f}.part-$$"
    download "${url}" "${size}" "${sha}" "${rel}" "${part}"
    mv "${part}" "${f}"
    continue
  fi
  target="${DEST}/${rel}"
  if archive_ok "${target}" "${size}" "${sha}" "${keep}"; then continue; fi
  rm -rf "${DL}" "${UNP}"; mkdir -p "${UNP}"
  download "${url}" "${size}" "${sha}" "${rel}" "${DL}/archive"
  case "${kind}" in
    tgz) tar -xzf "${DL}/archive" -C "${UNP}" || fail "${rel}: cannot unpack the archive" ;;
    tar.bz2) command -v bzip2 >/dev/null || fail "bzip2 is required to unpack ${rel}"
             tar -xjf "${DL}/archive" -C "${UNP}" || fail "${rel}: cannot unpack the archive" ;;
    *) fail "${rel}: unknown archive kind ${kind}" ;;
  esac
  rm -f "${DL}/archive"
  tops=("${UNP}"/*)
  [[ ${#tops[@]} -eq 1 && -d "${tops[0]}" ]] || fail "${rel}: the archive does not have exactly one top folder"
  top="${tops[0]}"
  IFS=',' read -ra ks <<< "${keep}"
  for k in "${ks[@]}"; do
    [[ -e "${top}/${k%/}" ]] || fail "${rel}: the archive has no ${k%/} (nothing installed)"
  done
  rm -rf "${target}"; mkdir -p "${target}"
  for k in "${ks[@]}"; do
    k="${k%/}"
    mkdir -p "${target}/$(dirname "${k}")"
    mv "${top}/${k}" "${target}/${k}"
  done
  printf '%s %s\n' "${sha}" "${size}" > "${target}/.voice-pin"
  rm -rf "${UNP}" "${DL}"
done <<< "${manifest}"
echo "fetch-voice: voice pack verified in ${DEST}" >&2
