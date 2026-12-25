#!/usr/bin/env python3
"""Tests for scripts/scan_release.py and its invocation in scripts/release.sh.

Uses stdlib unittest and temp dirs only. No network, under 1 s."""

import io
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
SCAN_RELEASE = SCRIPTS_DIR / "scan_release.py"
RELEASE_SH = SCRIPTS_DIR / "release.sh"


def run_scan(*args):
    cmd = [sys.executable, "-I", str(SCAN_RELEASE), *[str(a) for a in args]]
    return subprocess.run(cmd, capture_output=True, text=True)


class ScanReleaseTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="test_scan_release_"))
        self.tree = self.tmp / "dist"
        self.tree.mkdir()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_generic_rules_detect_and_redact_leaks(self):
        leaks = [
            "/home/alice/x",
            r"C:\Users\bob",
            "foo.tail1234.ts.net",
            "100.64.1.2",
            "sk-proj-abcdefghijklmnopqrstuvwxyz123456",
            "-1001234567890",
        ]
        (self.tree / "leaks.txt").write_text("\n".join(leaks) + "\n", encoding="utf-8")

        res = run_scan(self.tree)
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        combined = res.stdout + res.stderr
        self.assertTrue(combined.strip(), "expected redacted hit output")
        for secret in leaks:
            self.assertNotIn(secret, combined, f"unredacted leak in output: {secret}")

    def test_tar_archive_leak_detected_and_redacted(self):
        leak = "/home/alice/secret"
        tar_path = self.tree / "aux-linux-amd64.tar"
        payload = f'{{"path": "{leak}"}}\n'.encode("utf-8")
        with tarfile.open(tar_path, "w") as tf:
            info = tarfile.TarInfo("packages/app/config.json")
            info.size = len(payload)
            tf.addfile(info, io.BytesIO(payload))

        res = run_scan(self.tree)
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        combined = res.stdout + res.stderr
        self.assertTrue(combined.strip(), "expected redacted hit output")
        self.assertNotIn(leak, combined)

    def test_missing_denylist_prints_one_line_notice_and_runs_generic_rules(self):
        (self.tree / "VERSION").write_text("0.10.0\n", encoding="utf-8")
        res = run_scan(self.tree, "--denylist", "/nonexistent/denylist.txt")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        notice_lines = [
            line for line in (res.stdout + res.stderr).splitlines()
            if "denylist" in line.lower()
        ]
        self.assertEqual(len(notice_lines), 1, res.stdout + res.stderr)

        (self.tree / "leak.txt").write_text("/home/alice/x\n", encoding="utf-8")
        dirty = run_scan(self.tree, "--denylist", "/nonexistent/denylist.txt")
        self.assertEqual(dirty.returncode, 1, dirty.stdout + dirty.stderr)

    def test_present_denylist_case_insensitive_and_cs_prefix(self):
        denylist = self.tmp / "denylist.txt"
        denylist.write_text("mysecretowner\ncs:ExactCaseToken\n", encoding="utf-8")

        # Default is case-insensitive.
        target = self.tree / "info.txt"
        target.write_text("Owned by MySecretOwner\n", encoding="utf-8")
        res = run_scan(self.tree, "--denylist", denylist)
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        combined = res.stdout + res.stderr
        self.assertNotIn("MySecretOwner", combined)
        self.assertNotIn("mysecretowner", combined)

        # cs: is case-sensitive: wrong case passes, exact case fails.
        target.write_text("exactcasetoken\n", encoding="utf-8")
        res_wrong_case = run_scan(self.tree, "--denylist", denylist)
        self.assertEqual(res_wrong_case.returncode, 0, res_wrong_case.stdout + res_wrong_case.stderr)

        target.write_text("ExactCaseToken\n", encoding="utf-8")
        res_exact = run_scan(self.tree, "--denylist", denylist)
        self.assertEqual(res_exact.returncode, 1, res_exact.stdout + res_exact.stderr)
        self.assertNotIn("ExactCaseToken", res_exact.stdout + res_exact.stderr)

    def test_allowlist_clears_matching_hit(self):
        notes = self.tree / "notes"
        notes.mkdir()
        (notes / "dev.txt").write_text("path=/home/alice/x\n", encoding="utf-8")
        allow = self.tmp / "allow.txt"
        allow.write_text("notes/*.txt home_path # fixture test path\n", encoding="utf-8")

        res = run_scan(self.tree, "--allow", allow)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_allowlist_rejects_missing_reason_or_blanket_skips(self):
        self.assertTrue(SCAN_RELEASE.is_file(), f"missing {SCAN_RELEASE}")
        (self.tree / "VERSION").write_text("0.10.0\n", encoding="utf-8")
        bad_lines = [
            "notes/*.txt home_path",
            "notes/*.txt home_path #   ",
            "* home_path # blanket path",
            "*.txt * # blanket pattern",
        ]
        for idx, line in enumerate(bad_lines):
            allow = self.tmp / f"allow_{idx}.txt"
            allow.write_text(line + "\n", encoding="utf-8")
            res = run_scan(self.tree, "--allow", allow)
            self.assertNotEqual(res.returncode, 0, f"expected failure for allowlist line: {line!r}")

    def test_clean_tree_exits_zero(self):
        (self.tree / "VERSION").write_text("0.10.0\n", encoding="utf-8")
        (self.tree / "README.txt").write_text("trellis release artifact\n", encoding="utf-8")

        res = run_scan(self.tree)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_release_sh_invokes_scan_before_sha256sums_unconditionally(self):
        text = RELEASE_SH.read_text(encoding="utf-8")
        scan_match = re.search(r"scan_release\.py", text)
        self.assertIsNotNone(scan_match, "scripts/release.sh must invoke scan_release.py")
        sums_match = re.search(r">\s*SHA256SUMS\b", text)
        self.assertIsNotNone(sums_match, "scripts/release.sh must generate SHA256SUMS")
        self.assertLess(scan_match.start(), sums_match.start(), "scan_release.py must run before SHA256SUMS")

        # Ensure scan_release.py is not gated on ALLOW_DIRTY.
        for m in re.finditer(r"if\b[^\n]*ALLOW_DIRTY[^\n]*\n(.*?)\bfi\b", text, re.DOTALL):
            self.assertNotIn("scan_release.py", m.group(1), "scan_release.py must not be gated on ALLOW_DIRTY")


def make_tar(tar_path, members):
    """members: {relative path: text}. Written like release.sh's aux-<os>-<arch>.tar."""
    with tarfile.open(tar_path, "w") as tf:
        for name, text in members.items():
            payload = text.encode("utf-8")
            info = tarfile.TarInfo("./" + name)
            info.size = len(payload)
            tf.addfile(info, io.BytesIO(payload))


def hits_of(res):
    return [line for line in res.stdout.splitlines() if re.search(r":\d+: \[", line)]


REPO = SCRIPTS_DIR.parent
REAL_ALLOW = SCRIPTS_DIR / "release-scan-allow.txt"


class V1bReleaseScanTests(unittest.TestCase):
    """V1b (v1.1.0): the one real leak is gone, test code is not shipped, known false hits are allowed exactly."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="test_scan_release_v1b_"))
        self.tree = self.tmp / "dist"
        self.tree.mkdir()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_planted_owner_tailnet_host_is_still_caught_next_to_an_allowed_docs_example(self):
        make_tar(self.tree / "aux-linux-amd64.tar", {
            # the allowed docs example (exact value) and a planted real tailnet host in the SAME file
            "packages/aux-node/src/tailnet.ts": "// e.g. https://host.tailnet.ts.net\nconst h = 'build-box.tail0abc12.ts.net';\n",
            "node_modules/@trellis/aux-node/src/tailnet.js": "// e.g. https://host.tailnet.ts.net\n",
        })
        res = run_scan(self.tree, "--denylist", "/nonexistent/denylist.txt")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        hits = hits_of(res)
        self.assertEqual(len(hits), 1, res.stdout)
        self.assertIn("packages/aux-node/src/tailnet.ts:2: [tailnet_host]", hits[0])
        self.assertNotIn("tail0abc12", res.stdout + res.stderr)

    def test_manifest_sha256_values_are_not_wallet_addresses(self):
        digest = "bc1" + "0123456789abcdef" * 3 + "0123456789abc"  # 64 hex, starts like a bech32 address
        self.assertEqual(len(digest), 64)
        sha1 = "bc1e" + "0123456789abcdef" * 2 + "0123"  # a 40-hex git commit id in a third-party CHANGELOG
        self.assertEqual(len(sha1), 40)
        manifest = '{\n  "files": [\n    {"path": "a.js", "sha256": "sha256:%s", "size": 1}\n  ]\n}\n' % digest
        make_tar(self.tree / "aux-linux-amd64.tar", {
            "manifest.json": manifest,
            "node_modules/somelib/CHANGELOG.md": f"* fix ({sha1})\n",
            "node_modules/somelib/build/tsconfig.tsbuildinfo": '{"version":"%s"}\n' % digest,
        })
        res = run_scan(self.tree, "--denylist", "/nonexistent/denylist.txt")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_a_real_bech32_wallet_is_still_caught(self):
        (self.tree / "notes.txt").write_text("pay to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq\n", encoding="utf-8")
        res = run_scan(self.tree, "--denylist", "/nonexistent/denylist.txt")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn("[wallet_btc]", res.stdout)

    def test_allow_rule_with_an_exact_value_allows_only_that_value(self):
        (self.tree / "doc.txt").write_text("/home/me\n/home/alice\n", encoding="utf-8")
        allow = self.tmp / "allow.txt"
        allow.write_text("doc.txt home_path /home/me # docs example\n", encoding="utf-8")
        res = run_scan(self.tree, "--allow", allow, "--denylist", "/nonexistent/denylist.txt")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        hits = hits_of(res)
        self.assertEqual(len(hits), 1, res.stdout)
        self.assertIn("doc.txt:2: [home_path]", hits[0])

    def test_real_allowlist_parses_and_our_code_rules_name_an_exact_value(self):
        sys.path.insert(0, str(SCRIPTS_DIR))
        try:
            import scan_release
        finally:
            sys.path.pop(0)
        rules = scan_release.load_allowlist(str(REAL_ALLOW), required=True)
        self.assertTrue(rules)
        for glob, pattern_id, value in rules:
            third_party = re.search(r"node_modules/(?!@trellis/)", glob) is not None
            if not third_party:
                self.assertIsNotNone(value, f"a rule on our own code must name the exact value: {glob} {pattern_id}")
            if pattern_id == "tailnet_host":
                self.assertIsNotNone(value, f"tailnet hosts are allowed only by exact value: {glob}")

    def test_the_known_docs_examples_pass_with_the_real_allowlist(self):
        make_tar(self.tree / "aux-linux-amd64.tar", {
            "packages/pane/src/driver/safety.ts": "const META = '100.100.100.200';\n",
            "node_modules/@trellis/pane/src/driver/safety.js": "const META = '100.100.100.200';\n",
            "packages/browser-ext/src/protocol.ts": "// 100.100.100.200\n",
            "packages/aux-node/src/explore_hosts.ts": "// 192.168.1.10.nip.io\n",
            "packages/mission/src/assist/source_chat.ts": "// /home/me\n",
            "packages/mission/src/learn/app_name.ts": "// my-box.example-tailnet.ts.net\n",
            "node_modules/@types/node/net.d.ts": "// 192.168.1.1\n",
        })
        (self.tree / "policy" / "golden").mkdir(parents=True)
        (self.tree / "policy" / "golden" / "09_agent_outside_ws_windows_ask.json").write_text(
            '{"path": "C:\\\\Users\\\\Administrator\\\\x"}\n', encoding="utf-8")
        res = run_scan(self.tree, "--denylist", "/nonexistent/denylist.txt")
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_app_name_source_no_longer_names_the_owner_tailnet_host(self):
        text = (REPO / "auxiliary/packages/mission/src/learn/app_name.ts").read_text(encoding="utf-8")
        self.assertNotIn("tail0abc12", text)
        self.assertNotIn("ngom", text.lower())
        self.assertIn("my-box.example-tailnet.ts.net", text)

    def test_prune_dev_files_leaves_test_code_out_of_the_bundle(self):
        b = self.tmp / "bundle"
        files = {
            "packages/mission/src/learn/app_name.ts": "keep",
            "packages/mission/src/learn/app_name.test.ts": "drop",
            "packages/mission/static/operate.test.mjs": "drop",
            "packages/mission/static/operate.js": "keep",
            "packages/agent-runtime/src/test-harness.ts": "drop",
            "packages/context/src/fixtures.ts": "drop",
            "packages/memory/node_modules/.ignored/@trellis/aux-sdk/src/redact.ts": "drop",
            "packages/agent-runtime/node_modules/@trellis/context/src/fixtures.js": "drop",
            "packages/agent-runtime/node_modules/@trellis/context/src/index.js": "keep",
            "node_modules/@trellis/mission/src/learn/app_name.test.js": "drop",
            "node_modules/@trellis/mission/src/learn/app_name.js": "keep",
            "node_modules/.modules.yaml": "drop",
            "node_modules/.pnpm-workspace-state-v1.json": "drop",
            "node_modules/somelib/lib/thing.test.js": "keep",  # third-party files are not ours to prune
            "node_modules/somelib/lib/fixtures.js": "keep",
        }
        for rel, what in files.items():
            p = b / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(what, encoding="utf-8")
        res = subprocess.run([sys.executable, "-I", str(SCAN_RELEASE), "--prune-dev-files", str(b)],
                             capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        for rel, what in files.items():
            self.assertEqual((b / rel).exists(), what == "keep", rel)
        self.assertFalse((b / "packages/memory/node_modules/.ignored").exists())

    def test_release_sh_prunes_dev_files_before_the_manifest_and_the_tar(self):
        text = RELEASE_SH.read_text(encoding="utf-8")
        prune = re.search(r"scan_release\.py\"? --prune-dev-files", text)
        self.assertIsNotNone(prune, "release.sh must prune test code from the aux bundle")
        manifest = text.index('"manifest.json"')
        tar = text.index('-cf "${OUT}/aux-${os}-${arch}.tar"')
        self.assertLess(prune.start(), manifest)
        self.assertLess(prune.start(), tar)

    def _stage_shipped_release(self, stage_dir: Path) -> None:
        """Lay out shipped files in stage_dir as release.sh does."""
        get_src = REPO / "packaging" / "get"
        if get_src.is_dir():
            shutil.copytree(get_src, stage_dir / "get")

        bundle_dir = stage_dir / "_bundle"
        trellis_nm = bundle_dir / "node_modules" / "@trellis"
        packages_dir = REPO / "auxiliary" / "packages"
        if packages_dir.is_dir():
            for pkg in sorted(packages_dir.iterdir()):
                if not pkg.is_dir():
                    continue
                dest_pkg = trellis_nm / pkg.name
                for sub in ("src", "static"):
                    sub_dir = pkg / sub
                    if sub_dir.is_dir():
                        shutil.copytree(sub_dir, dest_pkg / sub)

        subprocess.run(
            [sys.executable, "-I", str(SCAN_RELEASE), "--prune-dev-files", str(bundle_dir)],
            check=True,
            capture_output=True,
            text=True,
        )

        tar_path = stage_dir / "aux-linux-amd64.tar"
        with tarfile.open(tar_path, "w") as tf:
            tf.add(bundle_dir / "node_modules", arcname="node_modules")
        shutil.rmtree(bundle_dir)

    def test_shipped_files_pass_release_scan(self):
        stage_dir = self.tmp / "shipped"
        stage_dir.mkdir()
        self._stage_shipped_release(stage_dir)
        res = run_scan(
            stage_dir,
            "--allow",
            SCRIPTS_DIR / "release-scan-allow.txt",
            "--denylist",
            stage_dir / "nonexistent-denylist.txt",
        )
        self.assertEqual(
            res.returncode,
            0,
            f"scan_release.py failed:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
        )

    def test_unlisted_private_ip_in_test_install_is_caught(self):
        stage_dir = self.tmp / "planted"
        stage_dir.mkdir()
        get_dst = stage_dir / "get"
        shutil.copytree(REPO / "packaging" / "get", get_dst)
        ps1 = get_dst / "test-install.ps1"
        ps1.write_text(
            ps1.read_text(encoding="utf-8") + "\n# planted test ip: 10.123.45.67\n",
            encoding="utf-8",
        )
        res = run_scan(
            stage_dir,
            "--allow",
            SCRIPTS_DIR / "release-scan-allow.txt",
            "--denylist",
            stage_dir / "nonexistent-denylist.txt",
        )
        self.assertEqual(
            res.returncode,
            1,
            f"expected scan_release.py to catch planted IP:\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}",
        )
        combined = res.stdout + res.stderr
        self.assertIn("private_ip", combined)
        self.assertIn("test-install.ps1", combined)


if __name__ == "__main__":
    unittest.main()
