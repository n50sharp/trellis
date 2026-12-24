#!/usr/bin/env bash
# D10 (v0.10.4): a release bundle without the verified MiniLM model must fail. No network: fixtures are file:// URLs.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "${tmp}"' EXIT
fails=0
check() { if [[ "$2" == "0" ]]; then echo "ok   - $1"; else echo "FAIL - $1"; fails=$((fails+1)); fi; }

# 1. nothing to fetch from (unreachable server): fails, no model files left
bash "${ROOT}/scripts/fetch-model.sh" "${tmp}/d1" "http://127.0.0.1:1" >"${tmp}/o1" 2>&1; rc=$?
[[ ${rc} -ne 0 ]]; check "unreachable model server fails the fetch" $?
[[ -z "$(find "${tmp}/d1" -type f 2>/dev/null)" ]]; check "no partial model file is left" $?

# 2. a server that returns wrong bytes: verification fails, nothing kept
fx="${tmp}/fx/Xenova/all-MiniLM-L6-v2/resolve/main"
mkdir -p "${fx}/onnx"; echo "not the model" > "${fx}/onnx/model_quantized.onnx"
bash "${ROOT}/scripts/fetch-model.sh" "${tmp}/d2" "file://${tmp}/fx" >"${tmp}/o2" 2>&1; rc=$?
[[ ${rc} -ne 0 ]] && grep -q "failed verification" "${tmp}/o2"; check "a wrong-checksum model is refused" $?
[[ ! -e "${tmp}/d2/onnx/model_quantized.onnx" ]]; check "the bad file is not kept" $?

# 3. a corrupt copy already in the cache is not accepted as is
mkdir -p "${tmp}/d3/onnx"; echo corrupt > "${tmp}/d3/onnx/model_quantized.onnx"
bash "${ROOT}/scripts/fetch-model.sh" "${tmp}/d3" "http://127.0.0.1:1" >"${tmp}/o3" 2>&1; rc=$?
[[ ${rc} -ne 0 ]]; check "a corrupt cached model fails when it cannot be re-fetched" $?

# 4. release.sh wires the fetch in, fails on it, and no longer ships without the model; bundles the vec library
grep -q 'fetch-model.sh' "${ROOT}/scripts/release.sh" && grep -q 'refusing to build the aux bundle without it' "${ROOT}/scripts/release.sh"; check "release.sh fails the build when the model cannot be fetched" $?
! grep -q 'aux falls back to the hash embedder' "${ROOT}/scripts/release.sh"; check "release.sh has no silent ship-without-model path" $?
grep -q 'sqlite-vec-windows-x64-0.1.9.tgz\|vec_plat' "${ROOT}/scripts/release.sh" && grep -q 'windows/amd64) vec_plat=windows-x64' "${ROOT}/scripts/release.sh"; check "release.sh bundles the windows sqlite-vec library" $?
(cd "${ROOT}" && sha256sum auxiliary/vendor/sqlite-vec/sqlite-vec-windows-x64-0.1.9.tgz | cut -d' ' -f1 | grep -qf - scripts/release.sh); check "the pinned vec sha256 matches the vendored tarball" $?

[[ ${fails} -eq 0 ]] && echo "release-model.test.sh: all passed" || { echo "release-model.test.sh: ${fails} failed"; exit 1; }
