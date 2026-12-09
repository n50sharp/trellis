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


if __name__ == "__main__":
    unittest.main()
