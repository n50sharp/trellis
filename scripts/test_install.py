"""T080 no-root tests of packaging/get/install.sh (spec 007 design decisions 4, 5, 15; scenario 1; E24-S01).

A loopback http.server serves a fake get dir: SHA256SUMS and a .deb built here with dpkg-deb that holds stub
trellisd and trellis-boot scripts recording their argv. install.sh runs with the test-only hooks
TRELLIS_ROOT=<tmp>, TRELLIS_DPKG=<stub that extracts with dpkg-deb -x> and --no-service. No real network.
"""

import base64
import functools
import hashlib
import http.server
import json
import os
import platform
import re
import shutil
import stat
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
INSTALL_SH = REPO / "packaging" / "get" / "install.sh"
ARCH = {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64", "arm64": "arm64"}.get(platform.machine().lower())
AUTHKEY = "tskey-auth-kSECRETxyz-ABCDEF0123456789"
INVITE = "inv_SECRET-0123456789abcdefABCDEF_xyz"
REALM_PUB = "ab" * 32

STUB_TRELLISD = r"""#!/bin/sh
echo "trellisd $*" >> "$TRELLIS_STUB_LOG"
if [ "$1 $2" = "realm pin" ]; then cp "$3" "$TRELLIS_STUB_LOG.pin"; fi
if [ "$1 $2" = "realm status" ]; then
  if [ -n "${TRELLIS_STUB_STATUS:-}" ]; then echo "$TRELLIS_STUB_STATUS"; else echo '{"role":"minion","state":"connected","node_id":"n-test1"}'; fi
fi
exit 0
"""
STUB_BOOT = """#!/bin/sh
echo "trellis-boot $*" >> "$TRELLIS_STUB_LOG"
"""
STUB_DPKG = """#!/bin/sh
echo "dpkg $*" >> "$TRELLIS_STUB_LOG"
case "$1" in
  --remove|--purge) exit 0 ;;
  *) exec dpkg-deb -x "$1" "$TRELLIS_ROOT" ;;
esac
"""


def sha256(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def join_arg(**over):
    body = {
        "v": 1, "get_url": "", "overlord_host": "trellis-overlord-o", "overlord_node_key": "nodekey:00ff",
        "realm_id": "r-test", "realm_pub": REALM_PUB, "epoch": 3, "sums_sha256": "", "invite": INVITE,
        "authkey": AUTHKEY, "os": "linux",
    }
    body.update(over)
    raw = json.dumps(body, separators=(",", ":")).encode()
    return "t7." + base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def build_deb(stage, dest, version):
    """A .deb named trellis_<version>_<arch>.deb holding the stub trellisd / trellis-boot; returns its file name."""
    for rel, body in (("opt/trellis/bin/trellisd", STUB_TRELLISD), ("opt/trellis/bin/trellis-boot", STUB_BOOT),
                      ("lib/systemd/system/trellis-boot.service", "[Unit]\nDescription=stub\n")):
        p = stage / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body)
        p.chmod(0o755)
    (stage / "DEBIAN").mkdir(exist_ok=True)
    (stage / "DEBIAN" / "control").write_text(
        f"Package: trellis\nVersion: {version}\nArchitecture: {ARCH}\nMaintainer: t <t@localhost>\nDescription: stub\n")
    name = f"trellis_{version}_{ARCH}.deb"
    subprocess.run(["dpkg-deb", "--root-owner-group", "--build", str(stage), str(dest / name)],
                   check=True, capture_output=True)
    return name


# An installed trellisd that answers `trellisd version` the way the real one does (core/cmd/trellisd/main.go).
STUB_INSTALLED = """#!/bin/sh
if [ "$1" = version ]; then echo "trellisd $TRELLIS_STUB_INSTALLED (abc1234) linux/amd64"; exit 0; fi
echo "old trellisd $*" >> "$TRELLIS_STUB_LOG"
exit 0
"""


def files_under(root):
    return sorted(str(p.relative_to(root)) for p in Path(root).rglob("*") if p.is_file())


@unittest.skipUnless(shutil.which("dpkg-deb") and shutil.which("sh") and ARCH, "needs dpkg-deb, sh, amd64/arm64")
class InstallShTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix="t080-"))
        cls.get = cls.tmp / "get"
        cls.get.mkdir()
        cls.deb_name = build_deb(cls.tmp / "stage", cls.get, "0.7.0")
        (cls.get / "SHA256SUMS").write_text(f"{sha256(cls.get / cls.deb_name)}  {cls.deb_name}\n")
        cls.sums_sha = sha256(cls.get / "SHA256SUMS")
        shutil.copy(INSTALL_SH, cls.get / "install.sh")
        cls.dpkg_stub = cls.tmp / "dpkg-stub.sh"
        cls.dpkg_stub.write_text(STUB_DPKG)
        handler = functools.partial(QuietHandler, directory=str(cls.tmp))
        cls.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="root-", dir=self.tmp))
        self.work = Path(tempfile.mkdtemp(prefix="work-", dir=self.tmp))
        self.log = self.work / "argv.log"

    def run_sh(self, *args, status=None):
        env = dict(os.environ, TRELLIS_ROOT=str(self.root), TRELLIS_DPKG=f"sh {self.dpkg_stub}",
                   TMPDIR=str(self.work), TRELLIS_STUB_LOG=str(self.log))
        env.pop("TRELLIS_STUB_STATUS", None)
        if status:
            env["TRELLIS_STUB_STATUS"] = status
        r = subprocess.run(["sh", str(INSTALL_SH), *args, "--no-service"], env=env, capture_output=True,
                           text=True, timeout=30)
        self.assertNotIn(AUTHKEY, r.stdout + r.stderr)
        self.assertNotIn(INVITE, r.stdout + r.stderr)
        return r

    def good_arg(self, get="get", **over):
        return join_arg(**{"get_url": f"{self.base}/{get}", "sums_sha256": self.sums_sha, **over})

    def tampered_dir(self, name, sums_text=None, deb_bytes=None):
        d = self.tmp / name
        if not d.exists():
            shutil.copytree(self.get, d)
            if sums_text is not None:
                (d / "SHA256SUMS").write_text(sums_text)
            if deb_bytes is not None:
                (d / self.deb_name).write_bytes(deb_bytes)
        return name

    def assert_mode_0600(self, p):
        self.assertTrue(p.is_file(), p)
        self.assertEqual(stat.S_IMODE(p.stat().st_mode), 0o600, p)

    def test_happy_path_writes_files_and_pins(self):
        r = self.run_sh(self.good_arg())
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("link up, node n-test1", r.stdout)
        state = self.root / "var/lib/trellis/core"
        cfg = self.root / "etc/trellis/core.toml"
        for p in (cfg, state / "fleetd/authkey", state / "fleetd/invite", state / "fleetd/pin.json"):
            self.assert_mode_0600(p)
        self.assertEqual((state / "fleetd/authkey").read_text().strip(), AUTHKEY)
        self.assertEqual((state / "fleetd/invite").read_text().strip(), INVITE)
        text = cfg.read_text()
        self.assertIn("[fleet]\nenabled = true\n", text)
        self.assertIn(f'authkey_file = "{state}/fleetd/authkey"', text)
        pin = json.loads((state / "fleetd/pin.json").read_text())
        self.assertEqual(pin, {"realm_id": "r-test", "realm_pub": REALM_PUB, "epoch": 3,
                               "overlord_node_key": "nodekey:00ff", "overlord_host": "trellis-overlord-o"})
        log = self.log.read_text()
        self.assertIn(f"trellisd realm pin {state}/fleetd/pin.json --state-dir {state}", log)
        self.assertIn("trellisd realm status", log)
        self.assertEqual(json.loads(Path(str(self.log) + ".pin").read_text()), pin)
        self.assertTrue((self.root / "opt/trellis/bin/trellisd").is_file())

    def test_config_keeps_other_tables(self):
        cfg = self.root / "etc/trellis/core.toml"
        cfg.parent.mkdir(parents=True)
        cfg.write_text('[budget]\nmax = 3\n\n[fleet]\nenabled = false\nhostname = "old"\n\n[other]\nx = 1\n')
        self.assertEqual(self.run_sh(self.good_arg()).returncode, 0)
        text = cfg.read_text()
        self.assertIn("[budget]\nmax = 3", text)
        self.assertIn("[other]\nx = 1", text)
        self.assertNotIn("enabled = false", text)
        self.assertEqual(text.count("[fleet]"), 1)

    def test_tampered_sums_refused_before_anything_written(self):
        d = self.tampered_dir("get-badsums", sums_text=f"{'0' * 64}  {self.deb_name}\n")
        r = self.run_sh(self.good_arg(get=d))
        self.assertEqual(r.returncode, 5, r.stderr)
        self.assertIn("SHA256SUMS does not match", r.stderr)
        self.assertEqual(files_under(self.root), [])
        self.assertFalse(self.log.exists())

    def test_tampered_deb_refused(self):
        deb = (self.get / self.deb_name).read_bytes()
        d = self.tampered_dir("get-baddeb", deb_bytes=deb[:-1] + bytes([deb[-1] ^ 1]))
        r = self.run_sh(self.good_arg(get=d))
        self.assertEqual(r.returncode, 5, r.stderr)
        self.assertIn("does not match SHA256SUMS", r.stderr)
        self.assertEqual(files_under(self.root), [])
        self.assertFalse(self.log.exists())

    def test_offline_bundle_same_checks(self):
        r = self.run_sh("--from", str(self.get), join_arg(get_url="http://unused.invalid", sums_sha256=self.sums_sha))
        self.assertEqual(r.returncode, 0, r.stderr)
        d = self.tmp / self.tampered_dir("get-badsums2", sums_text=f"{'1' * 64}  {self.deb_name}\n")
        self.root = Path(tempfile.mkdtemp(prefix="root-", dir=self.tmp))
        r = self.run_sh("--from", str(d), join_arg(get_url="http://unused.invalid", sums_sha256=self.sums_sha))
        self.assertEqual(r.returncode, 5)
        self.assertEqual(files_under(self.root), [])

    def test_uninstall_leaves_only_state_and_purge_removes_it(self):
        self.assertEqual(self.run_sh(self.good_arg()).returncode, 0)
        r = self.run_sh("--uninstall")
        self.assertEqual(r.returncode, 0, r.stderr)
        left = files_under(self.root)
        self.assertTrue(left)
        self.assertTrue(all(f.startswith("var/lib/trellis/core/") for f in left), left)
        self.assertIn("dpkg --remove trellis", self.log.read_text())
        r = self.run_sh("--uninstall", "--purge")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(files_under(self.root), [])
        self.assertIn("dpkg --purge trellis", self.log.read_text())

    def test_quarantine_prints_reason_and_approve_command(self):
        r = self.run_sh(self.good_arg(), status='{"state":"quarantined","reason":"invite expired","node_id":"n-q1"}')
        self.assertEqual(r.returncode, 8, r.stderr)
        self.assertIn("quarantined: invite expired", r.stdout)
        self.assertIn("trellisd node approve n-q1", r.stdout)

    def test_bad_arguments_refused(self):
        raw = base64.urlsafe_b64encode(b'{"v":1}').rstrip(b"=").decode()
        for arg, why in ((self.good_arg(v=2), "unknown join argument version"),
                         ("t8." + raw, "unknown join argument version"),
                         ("garbage", "must start with t7."),
                         (self.good_arg(os="windows"), "install.ps1"),
                         (self.good_arg(sums_sha256="abc"), "sums_sha256"),
                         (self.good_arg(authkey=""), "authkey")):
            r = self.run_sh(arg)
            self.assertEqual(r.returncode, 2, (why, r.stderr))
            self.assertIn(why, r.stderr)
        self.assertEqual(self.run_sh().returncode, 2)
        self.assertEqual(files_under(self.root), [])


    def test_readme_linux_line_runs_and_pins_the_script_hash(self):
        text = (REPO / "packaging/get/README.md").read_text()
        line = text.split("## Linux", 1)[1].split("```sh\n", 1)[1].split("\n```", 1)[0]
        self.assertTrue(line.startswith("curl -fsSL <get_url>/install.sh -o /tmp/trellis-install.sh && echo "
                                        '"<sha256>  /tmp/trellis-install.sh" | sha256sum -c - && sudo sh '
                                        "/tmp/trellis-install.sh <join-arg>"), line)
        script = str(self.work / "trellis-install.sh")
        env = dict(os.environ, TRELLIS_ROOT=str(self.root), TRELLIS_DPKG=f"sh {self.dpkg_stub}",
                   TMPDIR=str(self.work), TRELLIS_STUB_LOG=str(self.log))

        def run(pinned):
            cmd = (line.replace("<get_url>", f"{self.base}/get").replace("<sha256>", pinned)
                   .replace("/tmp/trellis-install.sh", script).replace("sudo sh", "sh")
                   .replace("<join-arg>", self.good_arg() + " --no-service"))
            return subprocess.run(["sh", "-c", cmd], env=env, capture_output=True, text=True, timeout=30)

        r = run("0" * 64)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(files_under(self.root), [])
        r = run(sha256(INSTALL_SH))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("link up", r.stdout)

    def versioned_get(self, version):
        """A get dir whose SHA256SUMS lists trellis_<version>_<arch>.deb; returns (dir name, sums sha)."""
        name = f"get-v{version}"
        d = self.tmp / name
        if not d.exists():
            d.mkdir()
            deb = build_deb(self.tmp / f"stage-v{version}", d, version)
            (d / "SHA256SUMS").write_text(f"{sha256(d / deb)}  {deb}\n")
        return name, sha256(d / "SHA256SUMS")

    def install_over(self, installed, version, *extra):
        name, sums = self.versioned_get(version)
        old = self.root / "opt/trellis/bin/trellisd"
        old.parent.mkdir(parents=True, exist_ok=True)
        old.write_text(STUB_INSTALLED)
        old.chmod(0o755)
        os.environ["TRELLIS_STUB_INSTALLED"] = installed
        try:
            return self.run_sh(*extra, self.good_arg(get=name, sums_sha256=sums))
        finally:
            os.environ.pop("TRELLIS_STUB_INSTALLED", None)

    def test_downgrade_refused_before_anything_changes(self):
        """D11: 1.1.1 over an installed 1.1.2 stops with one plain line; nothing is installed or written."""
        r = self.install_over("1.1.2", "1.1.1")
        self.assertEqual(r.returncode, 9, r.stderr)
        self.assertIn("Kheira 1.1.2 is installed; this is 1.1.1. Not installed (downgrade). "
                      "Use --allow-downgrade to do it anyway.", r.stderr)
        self.assertEqual(files_under(self.root), ["opt/trellis/bin/trellisd"])
        self.assertEqual((self.root / "opt/trellis/bin/trellisd").read_text(), STUB_INSTALLED, "the installed binary is kept")
        self.assertFalse(self.log.exists(), "no package command ran")

    def test_allow_downgrade_installs_anyway(self):
        r = self.install_over("1.1.2", "1.1.1", "--allow-downgrade")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("link up", r.stdout)
        self.assertIn("downgrade", r.stdout)

    def test_upgrade_and_same_version_install(self):
        for installed, new in (("1.1.1", "1.1.2"), ("1.1.2", "1.1.2"), ("1.1.9", "1.1.10"), ("dev", "1.1.1")):
            self.root = Path(tempfile.mkdtemp(prefix="root-", dir=self.tmp))
            r = self.install_over(installed, new)
            self.assertEqual(r.returncode, 0, (installed, new, r.stderr))
        r = self.install_over("1.1.10", "1.1.9")
        self.assertEqual(r.returncode, 9, "1.1.10 is newer than 1.1.9 (numbers, not text)")

    def test_deb_in_a_subdir_of_sums(self):
        d = self.tmp / "get-subdir"
        if not d.exists():
            (d / "linux-pkg").mkdir(parents=True)
            shutil.copy(self.get / self.deb_name, d / "linux-pkg" / self.deb_name)
            (d / "SHA256SUMS").write_text(f"{sha256(self.get / self.deb_name)} *linux-pkg/{self.deb_name}\n")
        r = self.run_sh(join_arg(get_url=f"{self.base}/get-subdir", sums_sha256=sha256(d / "SHA256SUMS")))
        self.assertEqual(r.returncode, 0, r.stderr)


class AuxStagingStructureTest(unittest.TestCase):
    """T178: both installers stage the aux bundle before the core starts (one ledger writer) and check it against SHA256SUMS."""

    def test_install_sh_stages_aux_after_core_start(self):
        text = INSTALL_SH.read_text()
        self.assertLess(text.index("\tstage_aux\n"), text.index('systemctl_ restart "$UNIT"'))
        self.assertIn('trellisd" ctl stage', text)
        self.assertIn("aux-linux-$ARCH.tar", text)
        self.assertIn("owner-keys.json", text[text.index("stage_aux() {"):])
        self.assertIn('--owner-keys "$WORK/owner-keys.json"', text)
        self.assertIn("sha256_of", text[text.index("stage_aux() {"):])
        self.assertIn("core-only install", text)

    def test_install_ps1_stages_aux_before_core_start(self):
        text = (INSTALL_SH.parent / "install.ps1").read_text()
        part = text.index("function Install-AgentPart")
        main = text.index("function Install-Trellis {")
        self.assertLess(part, main)
        body = text[main:text.index("# --- TrellisBoot service helpers")]
        self.assertLess(body.index("Install-AgentPart -Plan "), body.index("try { Start-Service -Name $ServiceName }"))
        self.assertIn("Invoke-Trellisd ctl stage ", text[part:main])
        self.assertIn("Start-Service -Name $ServiceName", text[part:main])
        self.assertIn("aux-windows-amd64.tar", text)
        self.assertIn("--owner-keys", text)
        self.assertIn("foreach ($f in $auxTar, $auxSig, $auxKeys) {", body)
        self.assertIn("Get-TrellisFile $j $f", body)
        self.assertIn("Test-TrellisFile $sums $f", body)
        self.assertIn("core-only install", text)
        self.assertNotIn("aux bundle", text)

    def test_install_ps1_asks_after_the_checks_and_before_any_change(self):
        """v1.5.0 ax31: whoever types an answer has files that are whole, and nothing on the machine was changed yet."""
        text = (INSTALL_SH.parent / "install.ps1").read_text()
        body = text[text.index("function Install-Trellis {"):text.index("# --- TrellisBoot service helpers")]
        checked, change = body.index("checksums ok"), body.index("$PSCmdlet.ShouldProcess")
        callers = [m.group(1) for m in re.finditer(r"^function ([\w-]+)(?:[^\n]*}$|.*?^})", text, re.S | re.M)
                   if m.group(1) != "Install-Trellis" and "Read-Host" in m.group(0)]
        asks = [m.start() for n in ["Read-Host", *callers] for m in re.finditer(r"(?<![\w-])%s(?![\w-])" % n, body)]
        self.assertTrue(asks, "Install-Trellis asks nothing")
        self.assertTrue(all(checked < a < change for a in asks), (checked, asks, change))

    def test_install_ps1_knows_the_join_line_of_a_local_group(self):
        text = (INSTALL_SH.parent / "install.ps1").read_text()
        parser = text[text.index("function ConvertFrom-TrellisJoinArg"):text.index("function Get-TrellisSha256")]
        for want in ("'net'", "'overlord_addr'", "bad net"):
            self.assertIn(want, parser)
        self.assertIn('"overlord_addr":"', text)   # in pin.json


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


if __name__ == "__main__":
    unittest.main()
