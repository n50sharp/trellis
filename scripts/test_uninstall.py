#!/usr/bin/env python3
"""T129 (spec 010 scenario 7, E24-S07): no-root tests of install.sh --uninstall and --check."""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
INSTALL_SH = REPO / "packaging" / "get" / "install.sh"

STUB_USERDEL = """#!/bin/sh
echo "userdel $*" >> "$TRELLIS_STUB_LOG"
if [ "${TRELLIS_FAIL_USERDEL:-0}" = "1" ]; then exit 1; fi
awk -F: -v u="$1" '$1 != u' "$TRELLIS_PASSWD" > "$TRELLIS_PASSWD.tmp" && mv "$TRELLIS_PASSWD.tmp" "$TRELLIS_PASSWD"
"""

STUB_GROUPDEL = """#!/bin/sh
echo "groupdel $*" >> "$TRELLIS_STUB_LOG"
if [ "${TRELLIS_FAIL_USERDEL:-0}" = "1" ]; then exit 1; fi
awk -F: -v g="$1" '$1 != g' "$TRELLIS_GROUP" > "$TRELLIS_GROUP.tmp" && mv "$TRELLIS_GROUP.tmp" "$TRELLIS_GROUP"
"""

STUB_DPKG = """#!/bin/sh
echo "dpkg $*" >> "$TRELLIS_STUB_LOG"
exit 0
"""


class UninstallShTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="t129-uninstall-"))
        self.root = self.tmp / "root"
        self.root.mkdir()
        self.log = self.tmp / "ops.log"
        self.passwd = self.tmp / "passwd"
        self.group = self.tmp / "group"
        self.passwd.write_text("root:x:0:0:root:/root:/bin/bash\n")
        self.group.write_text("root:x:0:\n")
        self.userdel = self.tmp / "userdel.sh"
        self.groupdel = self.tmp / "groupdel.sh"
        self.dpkg = self.tmp / "dpkg.sh"
        self.userdel.write_text(STUB_USERDEL)
        self.groupdel.write_text(STUB_GROUPDEL)
        self.dpkg.write_text(STUB_DPKG)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_sh(self, *args, fail_userdel=False):
        env = dict(
            os.environ,
            TRELLIS_ROOT=str(self.root),
            TRELLIS_PASSWD=str(self.passwd),
            TRELLIS_GROUP=str(self.group),
            TRELLIS_USERDEL=f"sh {self.userdel}",
            TRELLIS_GROUPDEL=f"sh {self.groupdel}",
            TRELLIS_DPKG=f"sh {self.dpkg}",
            TRELLIS_STUB_LOG=str(self.log),
        )
        if fail_userdel:
            env["TRELLIS_FAIL_USERDEL"] = "1"
        return subprocess.run(
            ["sh", str(INSTALL_SH), *args, "--no-service"],
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
        )

    def populate_tree(self, agents=("coder", "writer")):
        for rel in (
            "opt/trellis/bin/trellisd",
            "opt/trellis/bin/trellis-boot",
            "lib/systemd/system/trellis-boot.service",
            "etc/trellis/core.toml",
            "var/lib/trellis/core/ledger.db",
            "var/lib/trellis/core/fleetd/authkey",
        ):
            p = self.root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("stub\n")
        for a in agents:
            home = self.root / "var/lib/trellis/agents" / a
            ws = self.root / "srv/trellis/ws" / a
            home.mkdir(parents=True, exist_ok=True)
            ws.mkdir(parents=True, exist_ok=True)
            (home / "profile").write_text("data\n")
            (ws / "work.txt").write_text("work\n")
            with self.passwd.open("a") as f:
                f.write(f"trellis-a-{a}:x:998:998::{home}:/usr/sbin/nologin\n")
            with self.group.open("a") as f:
                f.write(f"trellis-a-{a}:x:998:\n")

    def test_check_before_and_after_uninstall_purge(self):
        r0 = self.run_sh("--check")
        self.assertEqual(r0.returncode, 0, r0.stdout + r0.stderr)
        self.assertIn("nothing left", r0.stdout)

        self.populate_tree(("coder", "writer"))
        r1 = self.run_sh("--check")
        self.assertEqual(r1.returncode, 1, r1.stdout + r1.stderr)
        lines = [ln for ln in r1.stdout.splitlines() if ln.strip()]
        text = r1.stdout
        self.assertIn("trellis-boot.service", text)
        self.assertIn("trellisd", text)
        self.assertIn("trellis-a-coder", text)
        self.assertIn("trellis-a-writer", text)
        self.assertIn("var/lib/trellis/core", text)
        self.assertGreaterEqual(len(lines), 6)

        ru = self.run_sh("--uninstall", "--purge")
        self.assertEqual(ru.returncode, 0, ru.stdout + ru.stderr)
        self.assertIn("nothing left", ru.stdout)

        # Users are removed before binaries/package removal.
        ops = self.log.read_text().splitlines()
        userdel_idx = next(i for i, ln in enumerate(ops) if ln.startswith("userdel "))
        dpkg_idx = next(i for i, ln in enumerate(ops) if ln.startswith("dpkg "))
        self.assertLess(userdel_idx, dpkg_idx, ops)

        self.assertFalse((self.root / "var/lib/trellis/agents").exists())
        self.assertFalse((self.root / "srv/trellis/ws").exists())
        self.assertFalse((self.root / "opt/trellis").exists())
        self.assertNotIn("trellis-a-", self.passwd.read_text())
        self.assertNotIn("trellis-a-", self.group.read_text())

        r2 = self.run_sh("--check")
        self.assertEqual(r2.returncode, 0, r2.stdout + r2.stderr)
        self.assertIn("nothing left", r2.stdout)

    def test_uninstall_keeps_state_but_removes_users_homes_and_workspaces(self):
        self.populate_tree(("coder",))
        ru = self.run_sh("--uninstall")
        self.assertEqual(ru.returncode, 0, ru.stdout + ru.stderr)
        self.assertTrue((self.root / "var/lib/trellis/core/ledger.db").is_file())
        self.assertFalse((self.root / "var/lib/trellis/agents").exists())
        self.assertFalse((self.root / "srv/trellis/ws").exists())
        self.assertNotIn("trellis-a-coder", self.passwd.read_text())
        self.assertIn("leftover state:", ru.stdout)

        rc = self.run_sh("--check")
        self.assertEqual(rc.returncode, 1)
        self.assertIn("leftover state:", rc.stdout)
        self.assertNotIn("trellis-a-coder", rc.stdout)

    def test_uninstall_purge_exits_1_when_user_leftover_remains(self):
        self.populate_tree(("coder",))
        ru = self.run_sh("--uninstall", "--purge", fail_userdel=True)
        self.assertEqual(ru.returncode, 1, ru.stdout + ru.stderr)
        self.assertIn("leftover user: trellis-a-coder", ru.stdout)


if __name__ == "__main__":
    unittest.main()
