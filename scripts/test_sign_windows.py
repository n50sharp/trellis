#!/usr/bin/env python3
"""T144: release.sh Authenticode layer, run against a fake osslsigncode and a dummy pfx (windows/amd64 only)."""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
RELEASE_SH = SCRIPTS_DIR / "release.sh"
FAKE = '#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -in) in="$2"; shift;; -out) out="$2"; shift;; esac; shift; done\ncp "$in" "$out"; echo AUTHENTICODE-MARK >> "$out"\n'


def release(tmp, env_extra, path_prefix=None):
    env = {k: v for k, v in os.environ.items() if not k.startswith(("TRELLIS_RELEASE_", "TRELLIS_AUTHENTICODE"))}
    env["TRELLIS_RELEASE_CACHE"] = "/nonexistent-trellis-cache"
    if path_prefix:
        env["PATH"] = f"{path_prefix}:{env['PATH']}"
    env.update(env_extra)
    out = Path(tempfile.mkdtemp(dir=tmp)) / "dist"
    res = subprocess.run(["bash", str(RELEASE_SH), "0.7.9-t144", "--out", str(out), "--targets", "windows/amd64",
                          "--unsigned", "--no-deb", "--allow-dirty"], capture_output=True, text=True, env=env)
    return res, out


@unittest.skipIf(any(shutil.which(t) is None for t in ("go", "git", "sha256sum")), "missing tools")
class SignWindowsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="test_sign_windows_")
        cls.bin = Path(cls.tmp) / "bin"
        cls.bin.mkdir()
        tool = cls.bin / "osslsigncode"
        tool.write_text(FAKE)
        tool.chmod(0o755)
        cls.pfx = Path(cls.tmp) / "cert.pfx"
        cls.pfx.write_bytes(b"dummy")
        cls.passf = Path(cls.tmp) / "pass"
        cls.passf.write_text("secret\n")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_signed_before_hashed(self):
        res, out = release(self.tmp, {"TRELLIS_AUTHENTICODE_PFX": str(self.pfx),
                                      "TRELLIS_AUTHENTICODE_PASS_FILE": str(self.passf)}, str(self.bin))
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertNotIn("secret", res.stdout + res.stderr)
        for exe in ("trellisd.exe", "trellis-boot.exe"):
            self.assertIn(b"AUTHENTICODE-MARK", (out / "windows-amd64" / exe).read_bytes())
        chk = subprocess.run(["sha256sum", "-c", "SHA256SUMS"], cwd=out, capture_output=True, text=True)
        self.assertEqual(chk.returncode, 0, chk.stdout + chk.stderr)
        self.assertIn("windows-amd64/trellisd.exe", (out / "SHA256SUMS").read_text())

    def test_unset_prints_one_line(self):
        res, out = release(self.tmp, {})
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("windows exes not Authenticode-signed", res.stdout)
        self.assertNotIn(b"AUTHENTICODE-MARK", (out / "windows-amd64" / "trellisd.exe").read_bytes())

    def test_missing_tool_is_error(self):
        empty = Path(self.tmp) / "nopath"
        empty.mkdir(exist_ok=True)
        env = {"TRELLIS_AUTHENTICODE_PFX": str(self.pfx), "TRELLIS_AUTHENTICODE_PASS_FILE": str(self.passf)}
        # hide any real osslsigncode by masking PATH entries that hold it
        real = shutil.which("osslsigncode")
        if real:
            self.skipTest("real osslsigncode on PATH")
        res, _ = release(self.tmp, env)
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("osslsigncode is required", res.stderr)


if __name__ == "__main__":
    unittest.main()
