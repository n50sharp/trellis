#!/usr/bin/env bash
# T079: release build, spec 007 design decision 16 (one build per OS, signed), stories E24-S02 / E24-S06,
# signature format docs/spec/05-design.md section 7.1.
#
#   scripts/release.sh <version> [--out dir] [--targets linux/amd64,linux/arm64,windows/amd64]
#                      [--unsigned] [--allow-dirty] [--expires RFC3339] [--no-deb] [--no-aux] [--no-live-check]
#
# Builds trellisd and trellis-boot once per target with the shared go tags, CGO_ENABLED=0, -trimpath and the
# version and commit baked in through -ldflags (as scripts/ci.sh does), so nothing calls git or the network at
# startup. Output layout (<out>, default dist/<version>):
#   VERSION                       the version string
#   <os>-<arch>/trellisd[.exe]    + .sig.json (kind core), name trellisd-<os>-<arch>
#   <os>-<arch>/trellis-boot[.exe]+ .sig.json (kind core), name trellis-boot-<os>-<arch>
#   policy/...                    the policy bundle (policy/)
#   get/...                       packaging/get, when present
#   chrome-headless-shell-win64.zip  pinned win64 browser when present in TRELLIS_RELEASE_CACHE (~/trellis-cache)
#   aux-<os>-<arch>.tar          T178: the aux bundle (manifest.json, aux packages, the pinned Node runtime as node[.exe])
#   aux-<os>-<arch>.sig.json     kind aux over its manifest.json; both skipped by --no-aux
#   trellis_<version>_<arch>.deb  per linux target (packaging/linux/build-deb.sh), unless --no-deb
#   SHA256SUMS                    sha256sum format over every other file (signature files and .debs included),
#                                 so the installer checks the .deb against the pinned, signed list (decision 4)
#   SHA256SUMS.sig.json           kind metadata
# The signing key is the file named by TRELLIS_RELEASE_KEY_FILE (read by path, never printed); its key id is
# TRELLIS_RELEASE_KEY_ID (default owner-release-dev-2026). Without a key the run fails unless --unsigned.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SIGNER="${ROOT}/auxiliary/scripts/sign-artifact.mts"

usage() { echo "usage: scripts/release.sh <version> [--out dir] [--targets list] [--unsigned] [--allow-dirty] [--expires RFC3339] [--no-deb] [--no-aux] [--no-live-check]" >&2; exit 2; }
die() { echo "release: $*" >&2; exit 1; }

# R1 (v1.2.0): strip other-OS onnxruntime, .d.ts/.d.mts/.d.cts/.map, and dependency src/ dirs whose package.json
# main/exports point outside src (e.g. openai), keeping LICENSE/THIRD_PARTY_NOTICES and never touching @trellis.
strip_aux_node_modules() {
  local bdir="$1" os="$2"
  local nm="${bdir}/node_modules"
  [[ -d "${nm}" ]] || return 0

  local keep_ort="${os}"
  case "${os}" in
    windows) keep_ort="win32" ;;
    linux) keep_ort="linux" ;;
  esac
  if [[ -d "${nm}/onnxruntime-node/bin/napi-v6" ]]; then
    for d in "${nm}"/onnxruntime-node/bin/napi-v6/*; do
      [[ -e "${d}" ]] || continue
      if [[ "$(basename "${d}")" != "${keep_ort}" ]]; then
        rm -rf "${d}"
      fi
    done
  fi

  find "${nm}" -path "${nm}/@trellis" -prune -o \
    -type f \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' \) -exec rm -f {} +

  node -e '
    const fs = require("fs"), path = require("path");
    const nm = process.argv[1];
    function usesSrc(val) {
      if (typeof val === "string") {
        const s = val.replace(/^\.\//, "");
        return s === "src" || s.startsWith("src/");
      }
      if (Array.isArray(val)) return val.some(usesSrc);
      if (val && typeof val === "object") return Object.values(val).some(usesSrc);
      return false;
    }
    function maybeStripPkg(pkgDir) {
      const srcDir = path.join(pkgDir, "src");
      if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) return;
      const pjPath = path.join(pkgDir, "package.json");
      if (!fs.existsSync(pjPath)) return;
      let pj;
      try { pj = JSON.parse(fs.readFileSync(pjPath, "utf8")); } catch { return; }
      if (usesSrc(pj.main) || usesSrc(pj.exports)) return;
      fs.rmSync(srcDir, { recursive: true, force: true });
    }
    for (const e of fs.readdirSync(nm, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === "@trellis" || e.name.startsWith(".")) continue;
      const p = path.join(nm, e.name);
      if (e.name.startsWith("@")) {
        for (const sub of fs.readdirSync(p, { withFileTypes: true })) {
          if (sub.isDirectory()) maybeStripPkg(path.join(p, sub.name));
        }
      } else {
        maybeStripPkg(p);
      }
    }
  ' "${nm}"
}

# M8 (v1.2.0, R206/R207): one copy of each workspace package in the aux bundle. Every node_modules/@trellis link or copy
# (pnpm's hoisted links and the nested copies cp -RL made of each package's dev links) is removed, then packages/<name>
# moves to node_modules/@trellis/<name> and is stripped to plain JS (release-strip-workspace.cjs). The relative imports
# between packages (../../memory/src/x.js) then reach the same files as the name imports (@trellis/memory): aux-node and
# each agent-runtime load every module once. The bundle has no packages/ dir; aux starts from
# node_modules/@trellis/aux-node/src/main.js.
layout_aux_workspace() {
  local bdir="$1"
  find "${bdir}" -path '*/node_modules/@trellis' -prune -exec rm -rf {} +
  mkdir -p "${bdir}/node_modules/@trellis"
  for pkg in "${bdir}"/packages/*/; do
    [[ -d "${pkg}" ]] || continue
    mv "${pkg%/}" "${bdir}/node_modules/@trellis/$(basename "${pkg}")"
  done
  rm -rf "${bdir}/packages"
  # links into the moved or removed packages (node_modules/.bin entries) now point nowhere: drop them; the third-party
  # links that remain become copies (`trellisd ctl stage` refuses symlinks in a bundle)
  find "${bdir}" -xtype l -delete
  for _pass in 1 2 3 4 5; do
    [[ -n "$(find "${bdir}" -type l -print -quit)" ]] || break
    while IFS= read -r -d '' lnk; do
      tgt="$(readlink -f "${lnk}")"; rm "${lnk}"; cp -RL "${tgt}" "${lnk}"
    done < <(find "${bdir}" -type l -print0)
  done
  [[ -z "$(find "${bdir}" -type l -print -quit)" ]] || die "aux bundle still has symlinks after flattening"
  # Node will not strip types under node_modules: the workspace packages ship as .js
  node "${ROOT}/scripts/release-strip-workspace.cjs" "${bdir}" >/dev/null || die "stripping types from the workspace packages failed"
}

if [[ "${1:-}" == "--strip-aux-bundle" ]]; then
  [[ $# -eq 3 ]] || usage
  strip_aux_node_modules "$2" "$3"
  exit 0
fi
if [[ "${1:-}" == "--layout-aux-bundle" ]]; then
  [[ $# -eq 2 ]] || usage
  layout_aux_workspace "$2"
  exit 0
fi

VERSION=""
OUT=""
TARGETS="linux/amd64,linux/arm64,windows/amd64"
UNSIGNED=0
ALLOW_DIRTY=0
EXPIRES=""
NO_DEB=0
NO_AUX=0
NO_LIVE_CHECK=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) [[ $# -ge 2 ]] || usage; OUT="$2"; shift 2 ;;
    --targets) [[ $# -ge 2 ]] || usage; TARGETS="$2"; shift 2 ;;
    --expires) [[ $# -ge 2 ]] || usage; EXPIRES="$2"; shift 2 ;;
    --unsigned) UNSIGNED=1; shift ;;
    --allow-dirty) ALLOW_DIRTY=1; shift ;;
    --no-deb) NO_DEB=1; shift ;;
    --no-aux) NO_AUX=1; shift ;;
    --no-live-check) NO_LIVE_CHECK=1; shift ;;
    -h|--help) usage ;;
    -*) echo "release: unknown flag $1" >&2; usage ;;
    *) [[ -z "${VERSION}" ]] || usage; VERSION="$1"; shift ;;
  esac
done
[[ -n "${VERSION}" ]] || usage
# A Debian-compatible version (build-deb.sh reuses it): digits first, an optional leading v.
[[ "${VERSION}" =~ ^v?[0-9]+(\.[0-9]+)*([.+~-][A-Za-z0-9.+~-]+)?$ ]] || die "version '${VERSION}' is not of the form 1.2.3[-suffix]"
OUT="${OUT:-${ROOT}/dist/${VERSION}}"

cd "${ROOT}"
if [[ "${ALLOW_DIRTY}" == "0" && -n "$(git status --porcelain --untracked-files=normal)" ]]; then
  die "working tree is dirty (commit first, or pass --allow-dirty)"
fi

KEY_FILE="${TRELLIS_RELEASE_KEY_FILE:-}"
KEY_ID="${TRELLIS_RELEASE_KEY_ID:-owner-release-dev-2026}"
if [[ "${UNSIGNED}" == "0" ]]; then
  [[ -n "${KEY_FILE}" ]] || die "TRELLIS_RELEASE_KEY_FILE is not set (pass --unsigned for an unsigned build)"
  [[ -r "${KEY_FILE}" ]] || die "TRELLIS_RELEASE_KEY_FILE does not name a readable file"
  command -v node >/dev/null || die "node is required to sign (auxiliary/scripts/sign-artifact.mts)"
fi
if [[ "${NO_DEB}" == "0" && ",${TARGETS}," == *",linux/"* ]]; then
  command -v dpkg-deb >/dev/null || die "dpkg-deb is required for the linux .deb (pass --no-deb to skip it)"
fi

mkdir -p "${OUT}"
OUT="$(cd "${OUT}" && pwd)"
[[ -z "$(ls -A "${OUT}")" ]] || die "output directory ${OUT} is not empty"

GO_TAGS="$(bash "${ROOT}/scripts/go-tags.sh")"
COMMIT="$(git rev-parse --short HEAD)"
LDFLAGS="-s -w -X trellis.dev/core/internal/version.Version=${VERSION} -X trellis.dev/core/internal/version.Commit=${COMMIT}"
printf '%s\n' "${VERSION}" > "${OUT}/VERSION"

IFS=',' read -r -a targets <<< "${TARGETS}"
binaries=()
helper_exes=() # trellis-priv: Authenticode-signed and in SHA256SUMS, but no core .sig.json (not a self-updating binary)
for target in "${targets[@]}"; do
  [[ "${target}" =~ ^[a-z0-9]+/[a-z0-9]+$ ]] || die "bad target '${target}' (want os/arch)"
  os="${target%/*}"
  arch="${target#*/}"
  ext=""
  [[ "${os}" == "windows" ]] && ext=".exe"
  out_dir="${OUT}/${os}-${arch}"
  mkdir -p "${out_dir}"
  echo "release: building ${os}/${arch} ${VERSION} (${COMMIT})"
  (
    cd "${ROOT}/core"
    CGO_ENABLED=0 GOOS="${os}" GOARCH="${arch}" go build -tags "${GO_TAGS}" -trimpath -ldflags "${LDFLAGS}" -o "${out_dir}/" ./cmd/trellisd ./cmd/trellis-boot ./cmd/trellis-priv
  )
  for b in trellisd trellis-boot trellis-priv; do
    [[ -f "${out_dir}/${b}${ext}" ]] || die "missing ${out_dir}/${b}${ext} after build"
    if [[ "${b}" == trellis-priv ]]; then helper_exes+=("${os}-${arch}/${b}${ext}"); else binaries+=("${os}-${arch}/${b}${ext}|${b}-${os}-${arch}"); fi
  done
  # T073: a release trellisd must carry ts_omit_peerapiserver.
  bash "${ROOT}/scripts/check-go-tags.sh" "${out_dir}/trellisd${ext}"
done

cp -R "${ROOT}/policy" "${OUT}/policy"
if [[ -d "${ROOT}/packaging/get" ]]; then
  cp -R "${ROOT}/packaging/get" "${OUT}/get"
else
  echo "release: packaging/get not present; release has no installer scripts"
fi

# E16-S18: build and include the Chrome extension zip so the node serves it at /get/trellis-browser-ext.zip.
# V13R: the zip carries Talk's browser voice files (the pinned `web` group); a build without them is not a release.
EXT_PKG="${ROOT}/auxiliary/packages/browser-ext"
CACHE_DIR="${TRELLIS_RELEASE_CACHE:-${HOME:-}/trellis-cache}"
if [[ -f "${EXT_PKG}/scripts/build.mjs" ]]; then
  if [[ "${NO_AUX}" == "0" ]] && command -v node >/dev/null; then
    TRELLIS_VOICE_GROUPS=web bash "${ROOT}/scripts/fetch-voice.sh" "${CACHE_DIR}/voice" || die "the browser voice files could not be fetched and verified; refusing to build the add-on without them"
    TRELLIS_VOICE_DIR="${CACHE_DIR}/voice" node "${EXT_PKG}/scripts/build.mjs" --version "${VERSION}" >/dev/null || die "building @trellis/browser-ext failed"
    python3 -I -m zipfile -l "${EXT_PKG}/dist/trellis-browser-ext.zip" | grep '^voice/' >/dev/null || die "trellis-browser-ext.zip has no voice/ folder"
  fi
  if [[ -f "${EXT_PKG}/dist/trellis-browser-ext.zip" ]]; then
    mkdir -p "${OUT}/get"
    cp "${EXT_PKG}/dist/trellis-browser-ext.zip" "${OUT}/get/trellis-browser-ext.zip"
    echo "release: copied trellis-browser-ext.zip to get/"
  fi
fi

if [[ ",${TARGETS}," == *",windows/"* ]]; then
  for cand in "${CACHE_DIR}/chs-win64.zip" "${CACHE_DIR}/chrome-headless-shell-win64.zip"; do
    if [[ -f "${cand}" ]]; then
      cp "${cand}" "${OUT}/chrome-headless-shell-win64.zip"
      echo "release: copied win64 browser zip from ${cand}"
      break
    fi
  done
  if [[ ! -f "${OUT}/chrome-headless-shell-win64.zip" ]]; then
    echo "release: win64 browser zip not in ${CACHE_DIR}; skipping"
  fi
fi

# T144: Authenticode-sign each windows .exe (owner certificate, read by path, never printed) BEFORE the Ed25519
# .sig.json and SHA256SUMS are computed, so every hash is of the signed exe.
if [[ ",${TARGETS}," == *",windows/"* ]]; then
  if [[ -n "${TRELLIS_AUTHENTICODE_PFX:-}" ]]; then
    command -v osslsigncode >/dev/null || die "osslsigncode is required to Authenticode-sign (TRELLIS_AUTHENTICODE_PFX is set)"
    [[ -r "${TRELLIS_AUTHENTICODE_PFX}" ]] || die "TRELLIS_AUTHENTICODE_PFX does not name a readable file"
    [[ -r "${TRELLIS_AUTHENTICODE_PASS_FILE:-}" ]] || die "TRELLIS_AUTHENTICODE_PASS_FILE does not name a readable file"
    for entry in "${binaries[@]}" "${helper_exes[@]}"; do
      f="${OUT}/${entry%%|*}"
      [[ "${f}" == *.exe ]] || continue
      ts=()
      [[ -n "${TRELLIS_AUTHENTICODE_TS:-}" ]] && ts=(-t "${TRELLIS_AUTHENTICODE_TS}")
      osslsigncode sign -pkcs12 "${TRELLIS_AUTHENTICODE_PFX}" -pass "$(cat "${TRELLIS_AUTHENTICODE_PASS_FILE}")" -h sha256 -n Trellis "${ts[@]}" -in "${f}" -out "${f}.signed" >/dev/null || die "Authenticode signing ${f##*/} failed"
      mv "${f}.signed" "${f}"
    done
    echo "release: windows exes Authenticode-signed"
  else
    echo "windows exes not Authenticode-signed"
  fi
fi

sign() { # <relative file> <kind> <name>
  local args=(sign "${OUT}/$1" --kind "$2" --name "$3" --version "${VERSION}" --key-id "${KEY_ID}" --key-file "${KEY_FILE}")
  [[ -n "${EXPIRES}" ]] && args+=(--expires "${EXPIRES}")
  node "${SIGNER}" "${args[@]}" >/dev/null || die "signing $1 failed"
}

if [[ "${UNSIGNED}" == "0" ]]; then
  for entry in "${binaries[@]}"; do
    sign "${entry%%|*}" core "${entry#*|}"
  done
fi

# T178: per target, the aux bundle dir (like core/e2e/e2e009 stageAuxBundle009: manifest.json, the aux packages, the
# Node runtime named by platform-pack.json), its manifest signed with kind aux, tarred as aux-<os>-<arch>.tar.
if [[ "${NO_AUX}" == "0" ]]; then
  command -v node >/dev/null || die "node is required for the aux bundle (pass --no-aux to skip it)"
  pack_get() { node -e 'const p=require(process.argv[1])[process.argv[2]];console.log((p&&p[process.argv[3]])||"")' "${ROOT}/packaging/platform-pack.json" "$1" "$2"; }
  for target in "${targets[@]}"; do
    os="${target%/*}"; arch="${target#*/}"
    case "${os}/${arch}" in
      linux/amd64) pack_key=node_linux64; exe=node ;;
      linux/arm64) pack_key=node_linux_arm64; exe=node ;;
      windows/amd64) pack_key=node_win64; exe=node.exe ;;
      *) die "no Node runtime pinned for ${os}/${arch} in packaging/platform-pack.json (pass --no-aux)" ;;
    esac
    cache_file="$(pack_get "${pack_key}" cache_file)"
    want_sha="$(pack_get "${pack_key}" sha256)"
    [[ -n "${cache_file}" ]] || die "platform-pack.json has no ${pack_key} entry"
    [[ -f "${CACHE_DIR}/${cache_file}" ]] || die "Node runtime ${CACHE_DIR}/${cache_file} is missing (${pack_key} in packaging/platform-pack.json); put it there or pass --no-aux"
    if [[ -n "${want_sha}" ]]; then
      [[ "$(sha256sum "${CACHE_DIR}/${cache_file}" | cut -d' ' -f1)" == "${want_sha}" ]] || die "${CACHE_DIR}/${cache_file} does not match the pinned sha256 ${want_sha}"
    fi
    bdir="$(mktemp -d)"
    for pkg in "${ROOT}"/auxiliary/packages/*/; do
      name="$(basename "${pkg}")"
      mkdir -p "${bdir}/packages/${name}"
      for part in src static package.json node_modules; do
        if [[ -e "${pkg}${part}" ]]; then cp -RL "${pkg}${part}" "${bdir}/packages/${name}/${part}"; fi
      done
    done
    # D18 (v0.10.6): minion pages serve the extension from packages/browser-ext/dist (aux-node/src/minion_pages.ts);
    # the loop above copies only src/static/package.json/node_modules, so ship the built zip in the bundle too (it moves
    # to node_modules/@trellis/browser-ext/dist with its package, still ../../browser-ext/dist from aux-node/src).
    if [[ -f "${EXT_PKG}/dist/trellis-browser-ext.zip" ]]; then
      mkdir -p "${bdir}/packages/browser-ext/dist"
      cp "${EXT_PKG}/dist/trellis-browser-ext.zip" "${bdir}/packages/browser-ext/dist/trellis-browser-ext.zip"
    fi
    # B1 (v0.10.2): the starter skills, copied into <state>/skills on first start. M8 (v1.2.0): at skills/starter, the
    # place aux-node/src/skills_home.ts starterSkillsSource looks from node_modules/@trellis/aux-node/src (../../../../)
    if [[ -d "${ROOT}/skills/starter" ]]; then mkdir -p "${bdir}/skills"; cp -R "${ROOT}/skills/starter" "${bdir}/skills/starter"; fi
    # D10 (v0.10.4): the MiniLM embedder model (all-MiniLM-L6-v2 int8, ~23 MB) is ALWAYS bundled, at
    # <bundle>/models/Xenova/all-MiniLM-L6-v2 (memory/src/model-files.ts finds it there). A missing or unverified
    # cache copy is fetched with scripts/fetch-model.sh (pinned URLs, size and SHA-256 from model-files.ts); if it
    # cannot be fetched and verified the build FAILS: no silent ship without it. The spike copy is no longer used.
    model_src="${CACHE_DIR}/models/Xenova/all-MiniLM-L6-v2"
    bash "${ROOT}/scripts/fetch-model.sh" "${model_src}" || die "the embedder model could not be fetched and verified; refusing to build the aux bundle without it"
    mkdir -p "${bdir}/models/Xenova"
    cp -R "${model_src}" "${bdir}/models/Xenova/all-MiniLM-L6-v2"
    echo "release: bundled embedder model ($(du -sb "${model_src}" | cut -f1) bytes, verified)"
    if [[ -d "${ROOT}/auxiliary/node_modules" ]]; then
      if command -v pnpm >/dev/null; then
        # production dependencies only: a workspace skeleton in the bundle dir, installed with --prod from the lockfile
        cp "${ROOT}/auxiliary/package.json" "${ROOT}/auxiliary/pnpm-lock.yaml" "${ROOT}/auxiliary/pnpm-workspace.yaml" "${bdir}/"
        cp -R "${ROOT}/auxiliary/vendor" "${bdir}/vendor"
        # hoisted: a flat node_modules, no .pnpm symlink farm (`trellisd ctl stage` refuses symlinks in a bundle)
        (cd "${bdir}" && pnpm install --prod --frozen-lockfile --offline --config.node-linker=hoisted >/dev/null) || die "pnpm install --prod for the aux bundle failed"
        rm -rf "${bdir}/vendor" "${bdir}/pnpm-lock.yaml" "${bdir}/pnpm-workspace.yaml"
      else
        cp -RL "${ROOT}/auxiliary/node_modules" "${bdir}/node_modules"
      fi
    fi
    # M8 (v1.2.0): packages/* become the one node_modules/@trellis/* copy each, stripped to .js (see layout_aux_workspace)
    layout_aux_workspace "${bdir}"
    # D10 (v0.10.4): the sqlite-vec loadable library for THIS target. pnpm only installs the build host's platform
    # package, so a windows bundle built on Linux had no vec0.dll (vectors:false on ryzen). The pinned upstream release
    # tarballs are vendored in auxiliary/vendor/sqlite-vec; each is checked against the sha256 below and unpacked as
    # node_modules/sqlite-vec-<platform>, and the other platforms' packages are dropped.
    case "${os}/${arch}" in
      linux/amd64) vec_plat=linux-x64; vec_sha=d75c33662b3ce690d122a5f4285a3acf2f6ba288c46331a7b1fad593b6da2908 ;;
      linux/arm64) vec_plat=linux-arm64; vec_sha=96a03e2ac0906b035085ec4e2307dd8076fb02673b8f5bb6659a5f4feeacd892 ;;
      windows/amd64) vec_plat=windows-x64; vec_sha=d1ecef6e86cb0a7db8718800a667802e54069cf8db71ce23f6f8867fc42511e3 ;;
    esac
    if [[ -d "${bdir}/node_modules" ]]; then
      vec_tgz="${ROOT}/auxiliary/vendor/sqlite-vec/sqlite-vec-${vec_plat}-0.1.9.tgz"
      [[ -f "${vec_tgz}" ]] || die "sqlite-vec library ${vec_tgz} is missing"
      [[ "$(sha256sum "${vec_tgz}" | cut -d' ' -f1)" == "${vec_sha}" ]] || die "${vec_tgz} does not match the pinned sha256 ${vec_sha}"
      for d in "${bdir}"/node_modules/sqlite-vec-*; do [[ -e "${d}" ]] && rm -rf "${d}"; done
      mkdir -p "${bdir}/node_modules/sqlite-vec-${vec_plat}"
      tar -xzf "${vec_tgz}" -C "${bdir}/node_modules/sqlite-vec-${vec_plat}" --strip-components=1
      ls "${bdir}/node_modules/sqlite-vec-${vec_plat}"/vec0.* >/dev/null 2>&1 || die "no vec0 library in ${vec_tgz}"
      echo "release: bundled sqlite-vec for ${os}/${arch} (sha256 ${vec_sha})"
    fi
    strip_aux_node_modules "${bdir}" "${os}"
    cp "${CACHE_DIR}/${cache_file}" "${bdir}/${exe}"
    chmod 0755 "${bdir}/${exe}"
    # V1b (v1.1.0): test code never ships. Leave out our *.test.ts/.mjs/.js, src/test-harness.ts and src/fixtures.ts
    # (in the node_modules/@trellis packages laid out above; no runtime file imports them),
    # node_modules/.ignored (pnpm's dev-only copies) and pnpm's state files (they hold the build box's home path).
    command -v python3 >/dev/null || die "python3 is required to prune test code from the aux bundle"
    python3 -I "${ROOT}/scripts/scan_release.py" --prune-dev-files "${bdir}" || die "pruning test code from the aux bundle failed"
    # the stager refuses empty directories (verifyBundleTree): the manifest lists files only
    find "${bdir}" -mindepth 1 -type d -empty -delete
    node -e '
      const fs=require("fs"),path=require("path"),crypto=require("crypto");
      const root=process.argv[1],files=[];
      (function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name);
        if(e.isDirectory())walk(p);else if(e.isFile()){const b=fs.readFileSync(p);
        files.push({path:path.relative(root,p).split(path.sep).join("/"),sha256:"sha256:"+crypto.createHash("sha256").update(b).digest("hex"),size:b.length});}}})(root);
      files.sort((a,b)=>a.path<b.path?-1:1);
      fs.writeFileSync(path.join(root,"manifest.json"),JSON.stringify({v:1,kind:"aux",version:process.argv[2],files},null,2));' "${bdir}" "${VERSION}"
    if [[ "${UNSIGNED}" == "0" ]]; then
      sargs=(sign "${bdir}/manifest.json" --kind aux --name "trellis-aux-${os}-${arch}" --version "${VERSION}" --key-id "${KEY_ID}" --key-file "${KEY_FILE}" --out "${OUT}/aux-${os}-${arch}.sig.json")
      if [[ -n "${EXPIRES}" ]]; then sargs+=(--expires "${EXPIRES}"); fi
      node "${SIGNER}" "${sargs[@]}" >/dev/null || die "signing the aux manifest for ${os}/${arch} failed"
    fi
    tar --hard-dereference -C "${bdir}" -cf "${OUT}/aux-${os}-${arch}.tar" .
    echo "release: aux bundle aux-${os}-${arch}.tar"
  done
fi

# The installers pin this public key set (owner-keys.json) for `trellisd ctl stage`; it is checked against SHA256SUMS.
if [[ "${UNSIGNED}" == "0" && "${NO_AUX}" == "0" ]]; then
  printf '{"keys":{"%s":"%s"}}\n' "${KEY_ID}" "$(node "${SIGNER}" pubkey --key-file "${KEY_FILE}")" > "${OUT}/owner-keys.json"
fi

# The .deb carries the signed binaries, so it is built after they are signed and before SHA256SUMS.
if [[ "${NO_DEB}" == "0" ]]; then
  for target in "${targets[@]}"; do
    [[ "${target%/*}" == "linux" ]] || continue
    bash "${ROOT}/packaging/linux/build-deb.sh" "${OUT}" "${target#*/}" --out "${OUT}" >/dev/null
  done
fi

# V1: scan staged release tree (including aux-*.tar) for owner paths, tailnet hosts, chat ids, keys before SHA256SUMS;
# --allow-dirty does not skip this gate.
command -v python3 >/dev/null || die "python3 is required for the release leak scan"
python3 -I "${ROOT}/scripts/scan_release.py" "${OUT}" || die "release leak scan failed"

# V2 (v1.1.1 D10): live-check the staged bundle on an empty machine with 0, 1 and 3 agent profiles before SHA256SUMS;
# --allow-dirty does not skip this gate (only explicit --no-live-check or --no-aux / cross-only builds skip it).
if [[ "${NO_LIVE_CHECK}" == "1" ]]; then
  echo "release: live check skipped (--no-live-check)"
elif [[ "${NO_AUX}" == "0" ]]; then
  host_os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  case "$(uname -m)" in
    x86_64|amd64) host_arch=amd64 ;;
    aarch64|arm64) host_arch=arm64 ;;
    *) host_arch="$(uname -m)" ;;
  esac
  if [[ -f "${OUT}/${host_os}-${host_arch}/trellisd" && -f "${OUT}/aux-${host_os}-${host_arch}.tar" ]]; then
    python3 -I "${ROOT}/scripts/live_check.py" "${OUT}" || die "release live check failed"
  else
    echo "release: live check skipped (no ${host_os}/${host_arch} bundle in ${OUT})"
  fi
else
  echo "release: live check skipped (--no-aux)"
fi

(
  cd "${OUT}"
  find . -type f ! -name SHA256SUMS ! -name SHA256SUMS.sig.json -printf '%P\n' | LC_ALL=C sort | xargs -d '\n' sha256sum > SHA256SUMS
)

if [[ "${UNSIGNED}" == "0" ]]; then
  sign SHA256SUMS metadata "SHA256SUMS"
  echo "release: ${VERSION} signed with key id ${KEY_ID} -> ${OUT}"
else
  echo "release: ${VERSION} is UNSIGNED (no .sig.json files written) -> ${OUT}"
fi
