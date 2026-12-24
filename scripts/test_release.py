#!/usr/bin/env python3
"""T079 (spec 007 design decisions 15 and 16, scenario 14): scripts/release.sh and packaging/linux/build-deb.sh.

Builds linux/amd64 once into a temp dir, signed with a throwaway Ed25519 key made here, then checks SHA256SUMS,
every .sig.json (with auxiliary/scripts/sign-artifact.mts) and the .deb. No network, no root."""

import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
RELEASE_SH = SCRIPTS_DIR / "release.sh"
BUILD_DEB = REPO_ROOT / "packaging" / "linux" / "build-deb.sh"
SIGNER = REPO_ROOT / "auxiliary" / "scripts" / "sign-artifact.mts"
VERSION = "0.7.9-t079"
KEY_ID = "owner-release-test"

GEN_KEY = (
    "const {generateKeyPairSync}=require('node:crypto');"
    "process.stdout.write(generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'}))"
)


def run(cmd, env=None, check=True):
    res = subprocess.run([str(c) for c in cmd], capture_output=True, text=True, env=env)
    if check and res.returncode != 0:
        raise AssertionError(f"{cmd} failed ({res.returncode}):\n{res.stdout}\n{res.stderr}")
    return res


def tools_missing():
    return [t for t in ("go", "node", "git", "sha256sum", "dpkg-deb") if shutil.which(t) is None]


def clean_env(**extra):
    env = {k: v for k, v in os.environ.items() if not k.startswith("TRELLIS_RELEASE_")}
    env.setdefault("TRELLIS_RELEASE_CACHE", "/nonexistent-trellis-cache")
    env.update(extra)
    return env


@unittest.skipIf(tools_missing(), f"missing tools: {tools_missing()}")
class ReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix="test_release_"))
        cls.key = cls.tmp / "release.pem"
        cls.key.write_text(run(["node", "-e", GEN_KEY]).stdout)
        cls.key.chmod(0o600)
        cls.pub = run(["node", SIGNER, "pubkey", "--key-file", cls.key]).stdout.strip()
        cls.out = cls.tmp / "dist"
        env = clean_env(TRELLIS_RELEASE_KEY_FILE=str(cls.key), TRELLIS_RELEASE_KEY_ID=KEY_ID)
        # --allow-dirty: the suite runs from a working tree that may hold uncommitted work.
        cls.res = run(["bash", RELEASE_SH, VERSION, "--out", cls.out, "--targets", "linux/amd64", "--allow-dirty", "--no-aux"], env=env)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def files(self):
        return sorted(p.relative_to(self.out).as_posix() for p in self.out.rglob("*") if p.is_file())

    def test_layout_and_key_not_printed(self):
        files = self.files()
        for want in ("VERSION", "SHA256SUMS", "SHA256SUMS.sig.json", "linux-amd64/trellisd", "linux-amd64/trellisd.sig.json",
                     "linux-amd64/trellis-boot", "linux-amd64/trellis-boot.sig.json", "policy/default.cedar",
                     f"trellis_{VERSION}_amd64.deb"):
            self.assertIn(want, files)
        self.assertEqual((self.out / "VERSION").read_text().strip(), VERSION)
        key_text = self.key.read_text()
        body = "".join(l for l in key_text.splitlines() if not l.startswith("-----"))
        for stream in (self.res.stdout, self.res.stderr):
            self.assertNotIn(body, stream)
            self.assertNotIn("PRIVATE KEY", stream)

    def test_sha256sums_lists_every_file(self):
        lines = (self.out / "SHA256SUMS").read_text().splitlines()
        listed = []
        for line in lines:
            m = re.fullmatch(r"([0-9a-f]{64})  (\S.*)", line)
            self.assertIsNotNone(m, f"not sha256sum format: {line!r}")
            listed.append(m.group(2))
        expect = [f for f in self.files() if f not in ("SHA256SUMS", "SHA256SUMS.sig.json")]
        self.assertEqual(sorted(listed), expect)
        # The installable .deb is inside the pinned, signed checksum chain (spec 007 decision 4, scenario 1).
        self.assertIn(f"trellis_{VERSION}_amd64.deb", listed)
        res = subprocess.run(["sha256sum", "--check", "--strict", "--quiet", "SHA256SUMS"], cwd=self.out,
                             capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_every_signature_verifies_with_node(self):
        sigs = [f for f in self.files() if f.endswith(".sig.json")]
        self.assertEqual(len(sigs), 3)  # trellisd, trellis-boot, SHA256SUMS
        for sig in sigs:
            target = self.out / sig[: -len(".sig.json")]
            meta = json.loads((self.out / sig).read_text())
            want_kind = "metadata" if target.name == "SHA256SUMS" else "core"
            self.assertEqual(meta["kind"], want_kind, sig)
            self.assertEqual(meta["version"], VERSION)
            self.assertEqual([s["key_id"] for s in meta["signers"]], [KEY_ID])
            run(["node", SIGNER, "verify", target, "--pub", self.pub])
        names = {json.loads((self.out / s).read_text())["name"] for s in sigs}
        self.assertEqual(names, {"trellisd-linux-amd64", "trellis-boot-linux-amd64", "SHA256SUMS"})
        # A wrong key is refused.
        other = self.tmp / "other.pem"
        other.write_text(run(["node", "-e", GEN_KEY]).stdout)
        other_pub = run(["node", SIGNER, "pubkey", "--key-file", other]).stdout.strip()
        res = run(["node", SIGNER, "verify", self.out / "SHA256SUMS", "--pub", other_pub], check=False)
        self.assertNotEqual(res.returncode, 0)

    def test_binary_has_baked_version(self):
        res = run([self.out / "linux-amd64" / "trellisd", "version"], env={"PATH": ""})
        self.assertRegex(res.stdout.strip(), rf"^trellisd {re.escape(VERSION)} \([0-9a-f]+\) linux/amd64$")

    def test_release_ldflags_strip_symbols(self):
        """v1.2.0 H5 (R207): the release build passes -s -w (no symbol table, no DWARF; buildinfo and panic stacks stay)."""
        line = next(l for l in RELEASE_SH.read_text().splitlines() if l.startswith("LDFLAGS="))
        self.assertRegex(line, r'LDFLAGS="-s -w ')
        self.assertIn("internal/version.Version=", line)
        # The built binaries really are stripped: a Go ELF keeps ".symtab" and ".debug_info" section names otherwise.
        for name in ("trellisd", "trellis-priv"):
            data = (self.out / "linux-amd64" / name).read_bytes()
            self.assertNotIn(b".symtab", data, name)
            self.assertNotIn(b".debug_info", data, name)

    def test_deb(self):
        debdir = self.tmp / "deb"
        res = run(["bash", BUILD_DEB, self.out, "amd64", "--out", debdir])
        deb = debdir / f"trellis_{VERSION}_amd64.deb"
        self.assertEqual(res.stdout.strip(), str(deb))
        info = run(["dpkg-deb", "--info", deb]).stdout
        self.assertIn("Package: trellis", info)
        self.assertIn(f"Version: {VERSION}", info)
        self.assertIn("Architecture: amd64", info)
        self.assertRegex(info, r"\bpostinst\b")
        self.assertRegex(info, r"\bprerm\b")
        contents = run(["dpkg-deb", "--contents", deb]).stdout
        for path in ("./opt/trellis/bin/trellisd", "./opt/trellis/bin/trellis-boot", "./opt/trellis/bin/trellisd.sig.json",
                     "./etc/trellis/policy/default.cedar", "./lib/systemd/system/trellis-boot.service"):
            self.assertIn(path, contents)
        self.assertRegex(contents, r"(?m)^-rwxr-xr-x root/root .* \./opt/trellis/bin/trellisd$")
        ctrl = self.tmp / "ctrl"
        run(["dpkg-deb", "--control", deb, ctrl])
        postinst = (ctrl / "postinst").read_text()
        prerm = (ctrl / "prerm").read_text()
        self.assertIn("systemctl enable", postinst)
        self.assertRegex(postinst, r"if \[ -f /etc/trellis/core\.toml \]; then\s+systemctl start")
        self.assertIn("systemctl stop", prerm)
        self.assertIn("systemctl disable", prerm)
        for name in ("postinst", "prerm", "postrm"):
            text = (ctrl / name).read_text()
            self.assertNotRegex(text, r"\b(curl|wget|apt-get|apt|nc|ssh|tailscale)\b", name)
            self.assertTrue(os.access(ctrl / name, os.X_OK), name)
        unit = self.tmp / "root"
        run(["dpkg-deb", "--extract", deb, unit])
        unit_text = (unit / "lib/systemd/system/trellis-boot.service").read_text()
        self.assertEqual(unit_text, (REPO_ROOT / "packaging/linux/trellis-boot.service").read_text())
        # core.toml gates only the postinst start, never the unit: a reboot must bring the core back.
        self.assertNotIn("Condition", unit_text)
        self.assertRegex(unit_text, r"(?m)^WantedBy=multi-user\.target$")
        # The .deb release.sh put under SHA256SUMS is the same package build-deb.sh makes from that release.
        released = run(["dpkg-deb", "--contents", self.out / f"trellis_{VERSION}_amd64.deb"]).stdout
        self.assertEqual(released, contents)

    def test_no_deb_flag(self):
        out = self.tmp / "nodeb"
        env = clean_env(TRELLIS_RELEASE_KEY_FILE=str(self.key), TRELLIS_RELEASE_KEY_ID=KEY_ID)
        run(["bash", RELEASE_SH, VERSION, "--out", out, "--targets", "linux/amd64", "--allow-dirty", "--no-aux", "--no-deb"], env=env)
        self.assertEqual(list(out.glob("*.deb")), [])
        self.assertNotIn(".deb", (out / "SHA256SUMS").read_text())

    def test_aux_bundle_signed_tarred_and_summed(self):
        """T178: a fake runtime in a temp cache gives aux-linux-amd64.tar + .sig.json, both in SHA256SUMS; --no-aux skips."""
        cache = self.tmp / "aux-cache"
        cache.mkdir()
        (cache / "node-linux-x64").write_bytes(b"#!/bin/sh\necho fake-node\n")
        out = self.tmp / "dist-aux"
        env = clean_env(TRELLIS_RELEASE_KEY_FILE=str(self.key), TRELLIS_RELEASE_KEY_ID=KEY_ID, TRELLIS_RELEASE_CACHE=str(cache))
        run(["bash", RELEASE_SH, VERSION, "--out", out, "--targets", "linux/amd64", "--allow-dirty", "--no-deb", "--no-live-check"], env=env)
        tarf, sig = out / "aux-linux-amd64.tar", out / "aux-linux-amd64.sig.json"
        self.assertTrue(tarf.is_file() and sig.is_file())
        sums = (out / "SHA256SUMS").read_text()
        self.assertIn("aux-linux-amd64.tar", sums)
        self.assertIn("aux-linux-amd64.sig.json", sums)
        self.assertIn("owner-keys.json", sums)
        self.assertIn("owner-release-test", json.loads((out / "owner-keys.json").read_text())["keys"])
        meta = json.loads(sig.read_text())
        self.assertEqual(meta["kind"], "aux")
        ex = self.tmp / "aux-extract"
        ex.mkdir()
        run(["tar", "-C", ex, "-xf", tarf])
        run(["node", SIGNER, "verify", ex / "manifest.json", "--sig", sig, "--pub", self.pub])
        manifest = json.loads((ex / "manifest.json").read_text())
        self.assertEqual(manifest["kind"], "aux")
        paths = [f["path"] for f in manifest["files"]]
        self.assertIn("node", paths)
        # M8 (v1.2.0): one copy of each package. No packages/ dir; aux-node and agent-runtime run from the stripped
        # node_modules/@trellis copies, and no @trellis package sits nested inside another one.
        self.assertFalse((ex / "packages").exists(), "the bundle must not ship packages/")
        self.assertEqual([p for p in paths if p.startswith("packages/")], [])
        self.assertIn("node_modules/@trellis/aux-node/src/main.js", paths)
        self.assertIn("node_modules/@trellis/agent-runtime/src/main.js", paths)
        # M8b (v1.2.0): version API resolves manifest.json from node_modules/@trellis/mission/src/web/version.js
        mission_version = ex / "node_modules/@trellis/mission/src/web/version.js"
        self.assertTrue(mission_version.is_file(), "stripped mission web/version.js missing from bundle")
        self.assertTrue((mission_version.parent / "../../../../../manifest.json").resolve().is_file())
        self.assertEqual([p for p in paths if p.startswith("node_modules/@trellis/") and p.endswith(".ts")], [])
        self.assertEqual([p for p in paths if "/node_modules/@trellis/" in p], [], "nested @trellis copies")
        # starter skills sit where aux-node/src/skills_home.ts looks from node_modules/@trellis/aux-node/src
        self.assertTrue(any(p.startswith("skills/starter/") for p in paths))
        self.assertFalse(any(p.startswith("starter-skills/") for p in paths))
        # A runtime missing from the cache is a plain message naming the file.
        res = run(["bash", RELEASE_SH, VERSION, "--out", self.tmp / "dist-aux2", "--targets", "linux/amd64", "--allow-dirty", "--no-deb"],
                  env=clean_env(TRELLIS_RELEASE_KEY_FILE=str(self.key), TRELLIS_RELEASE_CACHE=str(self.tmp / "empty-aux")), check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("node-linux-x64", res.stderr)
        # --no-aux skips the bundle.
        out3 = self.tmp / "dist-noaux"
        run(["bash", RELEASE_SH, VERSION, "--out", out3, "--targets", "linux/amd64", "--allow-dirty", "--no-deb", "--no-aux"], env=env)
        self.assertFalse((out3 / "aux-linux-amd64.tar").exists())


@unittest.skipIf(tools_missing(), f"missing tools: {tools_missing()}")
class ReleaseRefusalTests(unittest.TestCase):
    """Refusals happen before any build, in a throwaway local clone (no network)."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="test_release_refuse_"))
        self.clone = self.tmp / "repo"
        run(["git", "clone", "--quiet", "--shared", "--no-checkout", REPO_ROOT, self.clone])
        run(["git", "-C", self.clone, "checkout", "--quiet", "HEAD"])
        # The clone carries this script as it is on disk now, so the test sees uncommitted edits too.
        shutil.copy2(RELEASE_SH, self.clone / "scripts" / "release.sh")
        shutil.copytree(REPO_ROOT / "packaging" / "linux", self.clone / "packaging" / "linux", dirs_exist_ok=True)
        tracked = run(["git", "-C", self.clone, "ls-files", "scripts/release.sh", "packaging/linux"]).stdout.split()
        run(["git", "-C", self.clone, "update-index", "--assume-unchanged", *tracked])

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def release(self, *args, env=None):
        return run(["bash", self.clone / "scripts" / "release.sh", VERSION, "--out", self.tmp / "out", *args],
                   env=env or clean_env(), check=False)

    def test_refuses_dirty_tree(self):
        (self.clone / "untracked.txt").write_text("x")
        res = self.release("--unsigned")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("dirty", res.stderr)
        self.assertFalse((self.tmp / "out").exists())

    def test_refuses_missing_key_unless_unsigned(self):
        res = self.release()
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("TRELLIS_RELEASE_KEY_FILE", res.stderr)
        self.assertIn("--unsigned", res.stderr)
        res = self.release(env=clean_env(TRELLIS_RELEASE_KEY_FILE=str(self.tmp / "nope.pem")))
        self.assertNotEqual(res.returncode, 0)
        self.assertNotIn("nope.pem", res.stderr)

    def test_unsigned_writes_no_signatures(self):
        res = self.release("--unsigned", "--targets", "linux/amd64", "--no-aux")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("UNSIGNED", res.stdout)
        out = self.tmp / "out"
        self.assertEqual(list(out.rglob("*.sig.json")), [])
        self.assertTrue((out / "SHA256SUMS").is_file())
        self.assertTrue((out / "linux-amd64" / "trellisd").is_file())
        self.assertIn(f"trellis_{VERSION}_amd64.deb", (out / "SHA256SUMS").read_text())

    def test_rejects_bad_version(self):
        res = run(["bash", self.clone / "scripts" / "release.sh", "not-a-version", "--unsigned"], env=clean_env(), check=False)
        self.assertEqual(res.returncode, 1)
        self.assertIn("not of the form", res.stderr)


@unittest.skipIf(tools_missing(), f"missing tools: {tools_missing()}")
class ReleaseBrowserCacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="test_release_cache_"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_win64_browser_zip_copied_from_cache_and_skipped_when_absent(self):
        cache = self.tmp / "cache"
        cache.mkdir()
        zip_bytes = b"PK\x05\x06" + b"\x00" * 18
        (cache / "chs-win64.zip").write_bytes(zip_bytes)
        out_with = self.tmp / "with-cache"
        run(
            ["bash", RELEASE_SH, VERSION, "--out", out_with, "--targets", "windows/amd64", "--unsigned", "--allow-dirty", "--no-aux"],
            env=clean_env(TRELLIS_RELEASE_CACHE=str(cache)),
        )
        copied = out_with / "chrome-headless-shell-win64.zip"
        self.assertTrue(copied.is_file())
        self.assertEqual(copied.read_bytes(), zip_bytes)
        sums = (out_with / "SHA256SUMS").read_text()
        self.assertIn("chrome-headless-shell-win64.zip", sums)
        chk = subprocess.run(["sha256sum", "--check", "--strict", "--quiet", "SHA256SUMS"], cwd=out_with, capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, chk.stdout + chk.stderr)

        empty_cache = self.tmp / "empty-cache"
        empty_cache.mkdir()
        out_without = self.tmp / "without-cache"
        run(
            ["bash", RELEASE_SH, VERSION, "--out", out_without, "--targets", "windows/amd64", "--unsigned", "--allow-dirty", "--no-aux"],
            env=clean_env(TRELLIS_RELEASE_CACHE=str(empty_cache)),
        )
        self.assertFalse((out_without / "chrome-headless-shell-win64.zip").exists())
        self.assertNotIn("chrome-headless-shell-win64.zip", (out_without / "SHA256SUMS").read_text())


class ReleaseBundleStripTests(unittest.TestCase):
    """R1: strip other-OS onnxruntime, .d.ts/.map, and unused dependency src/ without touching @trellis or LICENSE."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="test_release_strip_"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _make_fake_bundle(self, name):
        bdir = self.tmp / name
        nm = bdir / "node_modules"
        files = {
            "onnxruntime-node/bin/napi-v6/linux/onnxruntime.node": b"linux-ort",
            "onnxruntime-node/bin/napi-v6/win32/onnxruntime.node": b"win32-ort",
            "some-pkg/index.js": b"module.exports = 1;\n",
            "some-pkg/index.d.ts": b"export const x: number;\n",
            "some-pkg/index.d.mts": b"export const x: number;\n",
            "some-pkg/index.d.cts": b"export const x: number;\n",
            "some-pkg/index.js.map": b"{}",
            "some-pkg/LICENSE": b"MIT",
            "some-pkg/THIRD_PARTY_NOTICES": b"notices",
            "openai/package.json": b'{"name":"openai","main":"index.js","exports":{".":"./index.js"}}',
            "openai/index.js": b"module.exports = {};\n",
            "openai/src/index.ts": b"export const a = 1;\n",
            "src-main-pkg/package.json": b'{"name":"src-main-pkg","main":"./src/index.js"}',
            "src-main-pkg/src/index.js": b"module.exports = 2;\n",
            "@trellis/core/src/index.js": b"export const t = 1;\n",
            "@trellis/core/index.d.ts": b"export const t: number;\n",
        }
        for rel, data in files.items():
            p = nm / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
        return bdir

    def test_strip_aux_bundle_linux_and_windows(self):
        bdir_lin = self._make_fake_bundle("linux")
        run(["bash", RELEASE_SH, "--strip-aux-bundle", bdir_lin, "linux"])
        nm_lin = bdir_lin / "node_modules"
        self.assertTrue((nm_lin / "onnxruntime-node/bin/napi-v6/linux/onnxruntime.node").is_file())
        self.assertFalse((nm_lin / "onnxruntime-node/bin/napi-v6/win32").exists())
        self.assertTrue((nm_lin / "some-pkg/index.js").is_file())
        self.assertTrue((nm_lin / "some-pkg/LICENSE").is_file())
        self.assertTrue((nm_lin / "some-pkg/THIRD_PARTY_NOTICES").is_file())
        for ext in ("index.d.ts", "index.d.mts", "index.d.cts", "index.js.map"):
            self.assertFalse((nm_lin / "some-pkg" / ext).exists(), ext)
        self.assertTrue((nm_lin / "openai/index.js").is_file())
        self.assertFalse((nm_lin / "openai/src").exists())
        self.assertTrue((nm_lin / "src-main-pkg/src/index.js").is_file())
        self.assertTrue((nm_lin / "@trellis/core/src/index.js").is_file())
        self.assertTrue((nm_lin / "@trellis/core/index.d.ts").is_file())

        bdir_win = self._make_fake_bundle("windows")
        run(["bash", RELEASE_SH, "--strip-aux-bundle", bdir_win, "windows"])
        nm_win = bdir_win / "node_modules"
        self.assertTrue((nm_win / "onnxruntime-node/bin/napi-v6/win32/onnxruntime.node").is_file())
        self.assertFalse((nm_win / "onnxruntime-node/bin/napi-v6/linux").exists())

    @unittest.skipIf(shutil.which("node") is None, "node is required")
    def test_workspace_layout_one_copy_of_each_package(self):
        """M8 (v1.2.0): packages/* move to node_modules/@trellis/* (stripped to .js) and every other @trellis copy goes,
        so a name import (@trellis/memory) and a relative one (../../memory/src) load the same module once."""
        bdir = self.tmp / "ws"
        files = {
            "packages/aux-node/package.json": '{"name":"@trellis/aux-node","type":"module"}',
            "packages/aux-node/src/main.ts": (
                'import { bump } from "@trellis/memory";\n'
                'import { count } from "../../memory/src/state.ts";\n'
                'const n: number = bump();\n'
                'const worker = new URL("./worker.ts", import.meta.url).pathname;\n'
                'console.log(JSON.stringify({ n, count: count(), worker: worker.slice(-9) }));\n'
            ),
            "packages/aux-node/src/worker.ts": "export {};\n",
            "packages/aux-node/src/main.test.ts": "export {};\n",
            "packages/memory/package.json": '{"name":"@trellis/memory","type":"module","exports":{".":"./src/index.ts"}}',
            "packages/memory/src/index.ts": 'export { bump } from "./state.ts";\n',
            "packages/memory/src/state.ts": "let c: number = 0;\nexport function bump(): number { return ++c; }\nexport function count(): number { return c; }\n",
            # what the bundle copy step and pnpm leave: real nested copies (cp -RL of the dev links) ...
            "packages/aux-node/node_modules/@trellis/memory/package.json": '{"name":"@trellis/memory","type":"module","exports":{".":"./src/index.js"}}',
            "packages/aux-node/node_modules/@trellis/memory/src/index.js": "let c = 100; export function bump() { return ++c; }\n",
            "packages/aux-node/node_modules/left-pad/index.js": "module.exports = 1;\n",
            "node_modules/some-dep/index.js": "module.exports = 2;\n",
        }
        for rel, data in files.items():
            p = bdir / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(data)
        # ... and the hoisted workspace links
        (bdir / "node_modules/@trellis").mkdir(parents=True)
        os.symlink("../../packages/memory", bdir / "node_modules/@trellis/memory")
        os.symlink("../../packages/aux-node", bdir / "node_modules/@trellis/aux-node")

        run(["bash", RELEASE_SH, "--layout-aux-bundle", bdir])

        tr = bdir / "node_modules/@trellis"
        self.assertFalse((bdir / "packages").exists())
        self.assertTrue((tr / "aux-node/src/main.js").is_file())
        self.assertTrue((tr / "aux-node/src/worker.js").is_file())
        self.assertFalse((tr / "aux-node/src/main.test.ts").exists())
        self.assertTrue((tr / "aux-node/node_modules/left-pad/index.js").is_file())
        self.assertTrue((bdir / "node_modules/some-dep/index.js").is_file())
        self.assertEqual(sorted(p.name for p in tr.iterdir()), ["aux-node", "memory"])
        self.assertEqual([p for p in bdir.rglob("*") if p.is_symlink()], [])
        self.assertEqual([p for p in tr.rglob("*.ts")], [])
        self.assertEqual([p for p in tr.rglob("@trellis")], [], "no nested @trellis copy may be left")
        self.assertIn('"./src/index.js"', (tr / "memory/package.json").read_text())
        res = run(["node", tr / "aux-node/src/main.js"])
        # count 1: the relative import saw the bump made through the name import (one module, not two copies);
        # a ".ts" path string next to the module (a worker) now names the .js file
        self.assertEqual(json.loads(res.stdout), {"n": 1, "count": 1, "worker": "worker.js"})


if __name__ == "__main__":
    unittest.main()
