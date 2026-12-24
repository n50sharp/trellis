#!/usr/bin/env python3
"""Card ax10, docs/v1.5.0/ax13-linux-folders.md 5.3/5.6: no-root tests of packaging/linux/postinst. An install by hand removes the
kept core (trellisd.lkg), so that the boot program cannot go back to a core that does not know the new folders."""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

POSTINST = Path(__file__).resolve().parent.parent / "packaging/linux/postinst"
KEPT = ("trellisd.lkg", "trellisd.lkg.sig.json")

# Writes every call into $T/ops.log and, at a start, which kept files are still there.
SYSTEMCTL = """#!/bin/sh
echo "$*" >>"$T/ops.log"
case "$1" in start) for f in "$TRELLIS_ROOT"/opt/trellis/bin/trellisd.lkg*; do [ ! -e "$f" ] || echo "at-start $f" >>"$T/ops.log"; done ;; esac
exit 0
"""


class PostinstTest(unittest.TestCase):
    def machine(self, *kept):
        """A temp root with an installed core, core.toml, a running systemd and these kept files."""
        self.tmp = Path(tempfile.mkdtemp(prefix="ax10-postinst-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.root = self.tmp / "root"
        self.bin = self.root / "opt/trellis/bin"
        for d in (self.bin, self.root / "etc/trellis", self.root / "run/systemd/system", self.tmp / "standins"):
            d.mkdir(parents=True)
        (self.root / "etc/trellis/core.toml").write_text("[core]\n")
        for name in ("trellisd", "trellis-boot", *kept):
            (self.bin / name).write_text(name)
        systemctl = self.tmp / "standins/systemctl"
        systemctl.write_text(SYSTEMCTL)
        systemctl.chmod(0o755)

    def run_postinst(self, *args):
        text = POSTINST.read_text()
        if os.geteuid() == 0 and "TRELLIS_ROOT" not in text:
            self.fail("not run as root: the script does not know TRELLIS_ROOT")
        env = {"PATH": f"{self.tmp}/standins:/usr/bin:/bin", "HOME": str(self.tmp), "T": str(self.tmp), "TRELLIS_ROOT": str(self.root)}
        r = subprocess.run(["sh", str(POSTINST), *args], env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(0, r.returncode, r.stderr)
        log = self.tmp / "ops.log"
        self.log = log.read_text().splitlines() if log.exists() else []
        return (r.stdout + r.stderr).splitlines()

    def test_configure_removes_the_kept_core_before_the_start_and_says_so_once(self):
        for kept in (KEPT, KEPT[:1], KEPT[1:]):
            with self.subTest(kept):
                self.machine(*kept)
                out = self.run_postinst("configure", "1.4.7")
                self.assertEqual(["trellis-boot", "trellisd"], sorted(os.listdir(self.bin)))
                self.assertEqual(1, len([line for line in out if "trellisd.lkg" in line]), out)
                self.assertIn("start trellis-boot.service", self.log)
                self.assertEqual([], [line for line in self.log if line.startswith("at-start")])

    def test_configure_without_a_kept_core_starts_and_prints_nothing(self):
        self.machine()
        self.assertEqual([], self.run_postinst("configure", ""))
        self.assertIn("start trellis-boot.service", self.log)

    def test_abort_leaves_the_kept_core(self):
        for word in ("abort-upgrade", "abort-deconfigure", "abort-remove"):
            with self.subTest(word):
                self.machine(*KEPT)
                out = self.run_postinst(word, "1.5.0")
                self.assertEqual([], [line for line in out if "lkg" in line])
                self.assertEqual(sorted(("trellisd", "trellis-boot", *KEPT)), sorted(os.listdir(self.bin)))


if __name__ == "__main__":
    unittest.main()
