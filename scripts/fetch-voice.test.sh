#!/usr/bin/env bash
# R77 (v0.11.2): the voice pack fetch must refuse bad or missing files and unpack archives to the listed files only.
# No network: fixtures are file:// URLs and a test manifest (TRELLIS_VOICE_MANIFEST) stands in for the real pins.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "${tmp}"' EXIT
fails=0
check() { if [[ "$2" == "0" ]]; then echo "ok   - $1"; else echo "FAIL - $1"; fails=$((fails+1)); fi; }
sz() { stat -c %s "$1"; }
sum() { sha256sum "$1" | cut -d' ' -f1; }

# fixtures: a tgz (top folder "package/", like npm), a tar.bz2 (top folder "model-x/"), and a plain file
fx="${tmp}/fx"; mkdir -p "${fx}" "${tmp}/src/package/dist" "${tmp}/src/model-x/data"
echo "engine js" > "${tmp}/src/package/index.js"; echo "junk" > "${tmp}/src/package/junk.txt"
echo "engine wasm" > "${tmp}/src/package/dist/a.wasm"
echo "weights" > "${tmp}/src/model-x/model.onnx"; echo "tokens" > "${tmp}/src/model-x/tokens.txt"
echo "huge test wav" > "${tmp}/src/model-x/test.wav"; echo "d1" > "${tmp}/src/model-x/data/one.txt"
tar -C "${tmp}/src" -czf "${fx}/engine-1.0.0.tgz" package
tar -C "${tmp}/src" -cjf "${fx}/model-x.tar.bz2" model-x
echo "plain body" > "${fx}/plain.bin"
manifest="${tmp}/manifest.tsv"
{
  printf 'engine\tengine/e\t%s\t%s\thttps://example.invalid/engine-1.0.0.tgz\ttgz\tindex.js,dist/a.wasm\n' "$(sz "${fx}/engine-1.0.0.tgz")" "$(sum "${fx}/engine-1.0.0.tgz")"
  printf 'stt\tstt/m\t%s\t%s\thttps://example.invalid/model-x.tar.bz2\ttar.bz2\tmodel.onnx,tokens.txt,data/\n' "$(sz "${fx}/model-x.tar.bz2")" "$(sum "${fx}/model-x.tar.bz2")"
  printf 'web\tweb/plain.bin\t%s\t%s\thttps://example.invalid/plain.bin\t-\t-\n' "$(sz "${fx}/plain.bin")" "$(sum "${fx}/plain.bin")"
} > "${manifest}"
run() { TRELLIS_VOICE_MANIFEST="${manifest}" bash "${ROOT}/scripts/fetch-voice.sh" "$@"; }

# 1. unreachable server: fails, nothing left
run "${tmp}/d1" "http://127.0.0.1:1" >"${tmp}/o1" 2>&1; rc=$?
[[ ${rc} -ne 0 ]]; check "unreachable voice server fails the fetch" $?
[[ -z "$(find "${tmp}/d1" -type f 2>/dev/null)" ]]; check "no partial voice file is left" $?

# 2. wrong bytes served: refused, nothing kept
bad="${tmp}/bad"; mkdir -p "${bad}"; echo "not the engine" > "${bad}/engine-1.0.0.tgz"
run "${tmp}/d2" "file://${bad}" >"${tmp}/o2" 2>&1; rc=$?
[[ ${rc} -ne 0 ]] && grep -q "failed verification" "${tmp}/o2"; check "a wrong-checksum voice file is refused" $?
[[ -z "$(find "${tmp}/d2" -type f 2>/dev/null)" ]]; check "the bad download is not kept (no .part, no unpacked file)" $?

# 3. good fixtures: verified, archives unpack to the listed files only
run "${tmp}/d3" "file://${fx}" >"${tmp}/o3" 2>&1; rc=$?
[[ ${rc} -eq 0 ]] && grep -q "voice pack verified" "${tmp}/o3"; check "good fixtures are fetched and verified" $?
[[ -f "${tmp}/d3/engine/e/index.js" && -f "${tmp}/d3/engine/e/dist/a.wasm" && -f "${tmp}/d3/stt/m/model.onnx" && -f "${tmp}/d3/stt/m/tokens.txt" && -f "${tmp}/d3/stt/m/data/one.txt" && -f "${tmp}/d3/web/plain.bin" ]]; check "listed files are in place (top folder stripped)" $?
[[ ! -e "${tmp}/d3/engine/e/junk.txt" && ! -e "${tmp}/d3/stt/m/test.wav" ]]; check "unlisted archive files are not kept" $?
[[ "$(cat "${tmp}/d3/stt/m/.voice-pin")" == "$(sum "${fx}/model-x.tar.bz2") $(sz "${fx}/model-x.tar.bz2")" ]]; check "an archive leaves a pin marker (sha256 and size)" $?
[[ -z "$(find "${tmp}/d3" -name '*.part*' -o -name '*.unpack*')" ]]; check "no temp files are left after success" $?

# 4. a second run keeps what is verified and does not need the server
run "${tmp}/d3" "http://127.0.0.1:1" >"${tmp}/o4" 2>&1; rc=$?
[[ ${rc} -eq 0 ]]; check "a verified pack is kept without fetching again" $?

# 5. a half-unpacked folder (no marker) is re-fetched, not trusted
rm "${tmp}/d3/stt/m/.voice-pin"
run "${tmp}/d3" "http://127.0.0.1:1" >"${tmp}/o5" 2>&1; rc=$?
[[ ${rc} -ne 0 ]]; check "an archive folder without its marker is not trusted" $?
run "${tmp}/d3" "file://${fx}" >"${tmp}/o5b" 2>&1; rc=$?
[[ ${rc} -eq 0 && -f "${tmp}/d3/stt/m/.voice-pin" ]]; check "it is fetched again and the marker is restored" $?

# 6. a kept file that is not in the archive fails (nothing half-installed)
sed 's|model.onnx,tokens.txt,data/|model.onnx,missing.bin|' "${manifest}" > "${tmp}/m2.tsv"
TRELLIS_VOICE_MANIFEST="${tmp}/m2.tsv" bash "${ROOT}/scripts/fetch-voice.sh" "${tmp}/d6" "file://${fx}" >"${tmp}/o6" 2>&1; rc=$?
[[ ${rc} -ne 0 && ! -e "${tmp}/d6/stt/m/model.onnx" ]]; check "a missing kept file fails and installs nothing for that archive" $?

# 7. the real pins read through node (no network): 7 TSV columns, every url https
node "${ROOT}/auxiliary/packages/mission/src/voice/assets.ts" manifest > "${tmp}/real.tsv" 2>"${tmp}/real.err"; rc=$?
[[ ${rc} -eq 0 ]] && awk -F'\t' 'NF!=7 || $5 !~ /^https:/ {bad=1} END{exit bad}' "${tmp}/real.tsv"; check "the real manifest prints 7 columns and https urls" $?

# 8. voice-pack.sh is wired to the fetch and does not touch the network on its own
grep -q 'fetch-voice.sh' "${ROOT}/scripts/voice-pack.sh" && grep -q 'tar ' "${ROOT}/scripts/voice-pack.sh"; check "voice-pack.sh fetches then tars" $?
TRELLIS_VOICE_MANIFEST="${manifest}" bash "${ROOT}/scripts/voice-pack.sh" "${tmp}/pack.tar.gz" "file://${fx}" >"${tmp}/o8" 2>&1; rc=$?
[[ ${rc} -eq 0 && -s "${tmp}/pack.tar.gz" ]] && tar tzf "${tmp}/pack.tar.gz" | grep -q 'stt/m/model.onnx' && grep -q 'voice pack:' "${tmp}/o8"; check "voice-pack.sh builds an archive and prints its size" $?

# 9. TRELLIS_VOICE_GROUPS limits the fetch to the named groups (the browser add-on only needs web)
TRELLIS_VOICE_GROUPS=web run "${tmp}/d9" "file://${fx}" >"${tmp}/o9" 2>&1; rc=$?
[[ ${rc} -eq 0 && -f "${tmp}/d9/web/plain.bin" && ! -e "${tmp}/d9/engine" && ! -e "${tmp}/d9/stt" ]] && ! grep -Eq 'fetching .*(engine-1\.0\.0\.tgz|model-x\.tar\.bz2)' "${tmp}/o9"; check "TRELLIS_VOICE_GROUPS=web fetches only the web files" $?
TRELLIS_VOICE_GROUPS=engine,web run "${tmp}/d9b" "file://${fx}" >"${tmp}/o9b" 2>&1; rc=$?
[[ ${rc} -eq 0 && -f "${tmp}/d9b/engine/e/index.js" && -f "${tmp}/d9b/web/plain.bin" && ! -e "${tmp}/d9b/stt" ]]; check "TRELLIS_VOICE_GROUPS=engine,web fetches both and no stt" $?

[[ ${fails} -eq 0 ]] && echo "fetch-voice.test.sh: all passed" || { echo "fetch-voice.test.sh: ${fails} failed"; exit 1; }
