#!/usr/bin/env python3
"""Tests for scripts/live_check.py and its invocation in scripts/release.sh.

Uses stdlib unittest, tempfile, and stub binaries only. No network, no node, no go."""

import io
import json
import os
import platform
import re
import shlex
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
LIVE_CHECK = SCRIPTS_DIR / "live_check.py"
RELEASE_SH = SCRIPTS_DIR / "release.sh"


def host_os_arch():
    system = platform.system().lower()
    machine = platform.machine().lower()
    os_name = {"linux": "linux", "darwin": "darwin", "windows": "windows"}.get(system, system)
    arch = {
        "x86_64": "amd64",
        "amd64": "amd64",
        "aarch64": "arm64",
        "arm64": "arm64",
    }.get(machine, machine)
    return os_name, arch


def make_py_stub(body: str) -> bytes:
    exe = sys.executable
    if len(exe) < 120 and " " not in exe:
        return f"#!{exe}\n{body}".encode("utf-8")
    quoted = shlex.quote(exe)
    return f"#!/bin/sh\nexec {quoted} -c {shlex.quote(body)} \"$@\"\n".encode("utf-8")


def build_stub_release(
    release_dir: Path,
    tracker_file: Path,
    fail_on_count: int | None = None,
    leak_line: str | None = None,
    home_tracker: Path | None = None,
    omit_aux_agent: str | None = None,
    aux_log_line: str | None = None,
    log_base_path: bool = False,
    aux_main: str = "node_modules/@trellis/aux-node/src/main.js",
    node_argv_tracker: Path | None = None,
):
    os_name, arch = host_os_arch()
    exe_suffix = ".exe" if os_name == "windows" else ""
    bin_dir = release_dir / f"{os_name}-{arch}"
    bin_dir.mkdir(parents=True, exist_ok=True)
    (release_dir / "policy").mkdir(parents=True, exist_ok=True)
    (release_dir / "policy" / "default.cedar").write_text(
        "permit(principal, action, resource);\n", encoding="utf-8"
    )

    trellisd_body = f"""
import json
import os
import signal
import sys
import threading
from pathlib import Path

TRACKER = {str(tracker_file)!r}
FAIL_ON_COUNT = {fail_on_count!r}
LEAK_LINE = {leak_line!r}
HOME_TRACKER = {str(home_tracker) if home_tracker else None!r}
OMIT_AUX_AGENT = {omit_aux_agent!r}
REQUIRE_AUX_LOG = {bool(aux_log_line or log_base_path)!r}

cmd = sys.argv[1] if len(sys.argv) > 1 else ""

if cmd == "serve":
    if HOME_TRACKER:
        home_val = os.environ.get("HOME", "")
        entries = sorted(p.name for p in Path(home_val).iterdir()) if home_val and Path(home_val).is_dir() else None
        with open(HOME_TRACKER, "a", encoding="utf-8") as f:
            f.write(json.dumps({{"home": home_val, "entries": entries}}) + "\\n")
    stop_ev = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop_ev.set())
    signal.signal(signal.SIGINT, lambda *_: stop_ev.set())
    if LEAK_LINE:
        print(LEAK_LINE, flush=True)
        print(LEAK_LINE, file=sys.stderr, flush=True)
    print("READY", flush=True)
    stop_ev.wait(timeout=30)
    sys.exit(0)

if cmd == "doctor":
    aux_cfg = os.environ.get("TRELLIS_AUX_CONFIG", "")
    agents_dir = Path(aux_cfg) / "agents" if aux_cfg else None
    names = sorted(p.stem for p in agents_dir.glob("*.toml")) if agents_dir and agents_dir.is_dir() else []
    count = len(names)
    with open(TRACKER, "a", encoding="utf-8") as f:
        f.write(f"{{count}}\\n")
    if FAIL_ON_COUNT is not None and count == FAIL_ON_COUNT:
        print(json.dumps({{"ok": False, "checks": [{{"name": "stub", "ok": False, "detail": "forced failure"}}]}}), flush=True)
        sys.exit(1)
    if REQUIRE_AUX_LOG and not (Path(os.environ.get("TRELLIS_AUX_STATE", "")) / "aux_logged").exists():
        print(json.dumps({{"ok": False, "checks": [{{"name": "aux-log", "ok": False, "detail": "waiting for aux log"}}]}}), flush=True)
        sys.exit(1)
    report = {{"ok": True, "checks": []}}
    if OMIT_AUX_AGENT is not None:
        report["aux"] = {{
            "agents": [{{"agent": n, "state": "running"}} for n in names if n != OMIT_AUX_AGENT]
        }}
    print(json.dumps(report), flush=True)
    sys.exit(0)

sys.exit(0)
"""
    trellisd_path = bin_dir / f"trellisd{exe_suffix}"
    trellisd_path.write_bytes(make_py_stub(trellisd_body))
    trellisd_path.chmod(0o755)

    node_body = f"""
import os
import signal
import sys
import threading
from pathlib import Path

LOG_BASE_PATH = {log_base_path!r}
AUX_LOG_LINE = {aux_log_line!r}
ARGV_TRACKER = {str(node_argv_tracker) if node_argv_tracker else None!r}

if ARGV_TRACKER:
    with open(ARGV_TRACKER, "a", encoding="utf-8") as f:
        f.write((sys.argv[1] if len(sys.argv) > 1 else "") + "\\n")

if LOG_BASE_PATH:
    base_dir = Path(os.environ["HOME"]).parent
    print(f"aux_base={{base_dir}}/runtime/logs/aux.log", flush=True)
if AUX_LOG_LINE:
    print(AUX_LOG_LINE, flush=True)
if LOG_BASE_PATH or AUX_LOG_LINE:
    Path(os.environ["TRELLIS_AUX_STATE"], "aux_logged").write_text("1", encoding="utf-8")

stop_ev = threading.Event()
signal.signal(signal.SIGTERM, lambda *_: stop_ev.set())
signal.signal(signal.SIGINT, lambda *_: stop_ev.set())
stop_ev.wait(timeout=30)
sys.exit(0)
"""
    node_bytes = make_py_stub(node_body)
    main_bytes = b"// stub aux-node main\n"

    tar_path = release_dir / f"aux-{os_name}-{arch}.tar"
    with tarfile.open(tar_path, "w") as tf:
        node_info = tarfile.TarInfo(f"./node{exe_suffix}")
        node_info.size = len(node_bytes)
        node_info.mode = 0o755
        tf.addfile(node_info, io.BytesIO(node_bytes))

        main_info = tarfile.TarInfo(f"./{aux_main}")
        main_info.size = len(main_bytes)
        main_info.mode = 0o644
        tf.addfile(main_info, io.BytesIO(main_bytes))


def run_live_check(
    release_dir: Path,
    tmpdir: Path,
    *extra_args,
    home_override: Path | None = None,
    path_prefix: Path | None = None,
):
    env = os.environ.copy()
    env["TMPDIR"] = str(tmpdir)
    env["TEMP"] = str(tmpdir)
    env["TMP"] = str(tmpdir)
    if home_override is not None:
        env["HOME"] = str(home_override)
    if path_prefix is not None:
        env["PATH"] = str(path_prefix) + os.pathsep + env.get("PATH", "")
    cmd = [
        sys.executable,
        "-I",
        str(LIVE_CHECK),
        str(release_dir),
        *[str(a) for a in extra_args],
    ]
    return subprocess.run(cmd, capture_output=True, text=True, env=env)


class LiveCheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="test_live_check_"))
        self.release_dir = self.tmp / "release"
        self.isolated_tmpdir = self.tmp / "tmpdir"
        self.isolated_tmpdir.mkdir()
        self.host_home = self.tmp / "host_home"
        self.host_home.mkdir()
        (self.host_home / "host_marker.txt").write_text("host", encoding="utf-8")
        self.tracker = self.tmp / "doctor_counts.txt"
        self.home_tracker = self.tmp / "home_tracker.jsonl"
        self.clean_denylist = self.tmp / "empty_denylist.txt"
        self.clean_denylist.write_text("# empty\n", encoding="utf-8")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def assert_no_live_tempdirs(self):
        leftovers = list(self.isolated_tmpdir.glob("trellis-live-*"))
        self.assertEqual(leftovers, [], f"leftover trellis-live-* temp dirs: {leftovers}")

    def test_doctor_ok_passes_and_sees_0_1_3_profiles(self):
        build_stub_release(self.release_dir, self.tracker, home_tracker=self.home_tracker)
        res = run_live_check(
            self.release_dir,
            self.isolated_tmpdir,
            "--denylist",
            self.clean_denylist,
            "--timeout",
            "10",
            "--poll-interval",
            "0.05",
            home_override=self.host_home,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        observed = [int(line) for line in self.tracker.read_text(encoding="utf-8").splitlines() if line.strip()]
        self.assertEqual(observed, [0, 1, 3], f"expected profile counts [0, 1, 3], got {observed}")
        home_records = [
            json.loads(line)
            for line in self.home_tracker.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        self.assertEqual(len(home_records), 3, f"expected 3 serve HOME records, got {home_records}")
        for rec in home_records:
            seen_home = Path(rec["home"])
            self.assertNotEqual(seen_home, self.host_home)
            self.assertTrue(seen_home.is_relative_to(self.isolated_tmpdir), f"HOME not in isolated TMPDIR: {seen_home}")
            self.assertTrue(seen_home.parent.name.startswith("trellis-live-"), f"HOME not under trellis-live-*: {seen_home}")
            self.assertEqual(rec["entries"], [], f"expected empty HOME at serve start, got {rec['entries']}")
        self.assert_no_live_tempdirs()

    def test_aux_runs_from_the_stripped_trellis_copy(self):
        """M8 (v1.2.0): the bundle has no packages/; aux starts from node_modules/@trellis/aux-node/src/main.js."""
        argv_tracker = self.tmp / "node_argv.txt"
        build_stub_release(self.release_dir, self.tracker, node_argv_tracker=argv_tracker)
        res = run_live_check(self.release_dir, self.isolated_tmpdir, "--denylist", self.clean_denylist,
                             "--timeout", "10", "--poll-interval", "0.05", home_override=self.host_home)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        started = [ln for ln in argv_tracker.read_text(encoding="utf-8").splitlines() if ln.strip()]
        self.assertEqual(len(started), 3, started)
        for entry in started:
            self.assertTrue(Path(entry).as_posix().endswith("/aux-bundle/node_modules/@trellis/aux-node/src/main.js"), entry)
        self.assert_no_live_tempdirs()

    def test_old_packages_layout_is_refused_with_a_plain_message(self):
        build_stub_release(self.release_dir, self.tracker, aux_main="packages/aux-node/src/main.ts")
        res = run_live_check(self.release_dir, self.isolated_tmpdir, "--denylist", self.clean_denylist,
                             "--timeout", "1", "--poll-interval", "0.05")
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertIn("missing node_modules/@trellis/aux-node/src/main.js", res.stdout + res.stderr)
        self.assert_no_live_tempdirs()

    def test_doctor_aux_agents_missing_profile_exits_1_naming_profile_count(self):
        build_stub_release(self.release_dir, self.tracker, omit_aux_agent="gamma")
        res = run_live_check(
            self.release_dir,
            self.isolated_tmpdir,
            "--denylist",
            self.clean_denylist,
            "--timeout",
            "1",
            "--poll-interval",
            "0.05",
        )
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        combined = res.stdout + res.stderr
        self.assertRegex(combined, r"\b3 profiles\b|\b3\b", f"expected failing profile count in output: {combined}")
        self.assert_no_live_tempdirs()

    def test_doctor_failing_exits_1_naming_profile_count_and_cleans_temp(self):
        build_stub_release(self.release_dir, self.tracker, fail_on_count=1)
        res = run_live_check(
            self.release_dir,
            self.isolated_tmpdir,
            "--denylist",
            self.clean_denylist,
            "--timeout",
            "1",
            "--poll-interval",
            "0.05",
        )
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        combined = res.stdout + res.stderr
        self.assertRegex(combined, r"\b1 profile\b|\b1\b", f"expected failing profile count in output: {combined}")
        self.assert_no_live_tempdirs()

    def test_owner_term_in_temp_log_exits_1_and_cleans_temp(self):
        owner_term = "OwnerSecretTermXYZ987"
        denylist = self.tmp / "denylist.txt"
        denylist.write_text(f"{owner_term}\n", encoding="utf-8")
        build_stub_release(
            self.release_dir,
            self.tracker,
            leak_line=f"booted with {owner_term} in log",
        )
        res = run_live_check(
            self.release_dir,
            self.isolated_tmpdir,
            "--denylist",
            denylist,
            "--timeout",
            "10",
            "--poll-interval",
            "0.05",
        )
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        combined = res.stdout + res.stderr
        self.assertNotIn(owner_term, combined, f"unredacted owner term leaked in output: {combined}")
        self.assert_no_live_tempdirs()

    def test_release_sh_runs_live_check_after_scan_before_sha256sums_even_with_allow_dirty(self):
        text = RELEASE_SH.read_text(encoding="utf-8")
        scan_matches = list(re.finditer(r"scan_release\.py", text))
        self.assertTrue(scan_matches, "scripts/release.sh must invoke scan_release.py")
        last_scan = scan_matches[-1]
        live_match = re.search(r"live_check\.py", text)
        self.assertIsNotNone(live_match, "scripts/release.sh must invoke live_check.py")
        sums_match = re.search(r">\s*SHA256SUMS\b", text)
        self.assertIsNotNone(sums_match, "scripts/release.sh must generate SHA256SUMS")
        self.assertLess(last_scan.start(), live_match.start(), "live_check.py must run after scan_release.py")
        self.assertLess(live_match.start(), sums_match.start(), "live_check.py must run before SHA256SUMS")

        for m in re.finditer(r"if\b[^\n]*ALLOW_DIRTY[^\n]*\n(.*?)\bfi\b", text, re.DOTALL):
            self.assertNotIn("live_check.py", m.group(1), "live_check.py must not be gated on ALLOW_DIRTY")

    def _make_tailscale_stub_bin(self, *, status_payload: dict | None = None, exit_code: int = 0) -> Path:
        stub_bin = self.tmp / "stub_bin"
        stub_bin.mkdir(parents=True, exist_ok=True)
        if status_payload is not None:
            body = (
                "import json, sys\n"
                f"PAYLOAD = {status_payload!r}\n"
                "if sys.argv[1:3] == ['status', '--json']:\n"
                "    print(json.dumps(PAYLOAD), flush=True)\n"
                "    sys.exit(0)\n"
                "sys.exit(1)\n"
            )
        else:
            body = f"import sys\nsys.exit({exit_code})\n"
        ts_path = stub_bin / "tailscale"
        ts_path.write_bytes(make_py_stub(body))
        ts_path.chmod(0o755)
        return stub_bin

    def test_temp_base_outside_home_when_tmpdir_under_home_and_base_path_in_log_passes(self):
        fake_home = self.tmp / "FakeOwnerHomeXYZ"
        tmpdir_under_home = fake_home / "tmp"
        tmpdir_under_home.mkdir(parents=True)
        denylist = self.tmp / "denylist_a1.txt"
        denylist.write_text("FakeOwnerHomeXYZ\n", encoding="utf-8")

        build_stub_release(
            self.release_dir,
            self.tracker,
            home_tracker=self.home_tracker,
            log_base_path=True,
        )
        res = run_live_check(
            self.release_dir,
            tmpdir_under_home,
            "--denylist",
            denylist,
            "--timeout",
            "10",
            "--poll-interval",
            "0.05",
            home_override=fake_home,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        home_records = [
            json.loads(line)
            for line in self.home_tracker.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        self.assertEqual(len(home_records), 3, f"expected 3 serve HOME records, got {home_records}")
        for rec in home_records:
            seen_home = Path(rec["home"])
            self.assertFalse(
                seen_home.is_relative_to(fake_home),
                f"expected temp HOME outside $HOME ({fake_home}), got {seen_home}",
            )
            self.assertFalse(
                seen_home.parent.exists(),
                f"expected temp base to be cleaned up, still exists: {seen_home.parent}",
            )

    def test_temp_base_path_masked_in_log_when_tmpdir_outside_home_passes(self):
        custom_tmpdir = self.tmp / "CustomTempBaseXYZ"
        custom_tmpdir.mkdir()
        denylist = self.tmp / "denylist_a2.txt"
        denylist.write_text("CustomTempBaseXYZ\n", encoding="utf-8")

        build_stub_release(self.release_dir, self.tracker, log_base_path=True)
        res = run_live_check(
            self.release_dir,
            custom_tmpdir,
            "--denylist",
            denylist,
            "--timeout",
            "10",
            "--poll-interval",
            "0.05",
            home_override=self.host_home,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(
            list(custom_tmpdir.glob("trellis-live-*")),
            [],
            f"leftover trellis-live-* temp dirs in {custom_tmpdir}",
        )

    def test_host_tailnet_and_hostname_in_temp_log_passes(self):
        stub_bin = self._make_tailscale_stub_bin(
            status_payload={"Self": {"DNSName": "stub-box.tail99887.ts.net.", "HostName": "StubBoxAlias"}}
        )
        hostname = socket.gethostname()
        denylist = self.tmp / "denylist_b1.txt"
        denylist.write_text(f"{hostname}\nStubBoxAlias\n", encoding="utf-8")

        build_stub_release(
            self.release_dir,
            self.tracker,
            aux_log_line=f"host={hostname} tailnet=stub-box.tail99887.ts.net alias=stubboxalias",
        )
        res = run_live_check(
            self.release_dir,
            self.isolated_tmpdir,
            "--denylist",
            denylist,
            "--timeout",
            "10",
            "--poll-interval",
            "0.05",
            home_override=self.host_home,
            path_prefix=stub_bin,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assert_no_live_tempdirs()

    def test_absent_or_failing_tailscale_does_not_break_hostname_masking(self):
        stub_bin = self._make_tailscale_stub_bin(exit_code=1)
        hostname = socket.gethostname()
        denylist = self.tmp / "denylist_b2.txt"
        denylist.write_text(f"{hostname}\n", encoding="utf-8")

        build_stub_release(
            self.release_dir,
            self.tracker,
            aux_log_line=f"host={hostname}",
        )
        res = run_live_check(
            self.release_dir,
            self.isolated_tmpdir,
            "--denylist",
            denylist,
            "--timeout",
            "10",
            "--poll-interval",
            "0.05",
            home_override=self.host_home,
            path_prefix=stub_bin,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assert_no_live_tempdirs()

    def test_non_temp_home_path_and_denylist_still_fail_with_host_masking(self):
        stub_bin = self._make_tailscale_stub_bin(
            status_payload={"Self": {"DNSName": "stub-box.tail99887.ts.net.", "HostName": "StubBoxAlias"}}
        )
        fake_home = self.tmp / "FakeMaskTestHome"
        tmpdir_under_home = fake_home / "tmp"
        tmpdir_under_home.mkdir(parents=True)

        release_home_leak = self.tmp / "release_home_leak"
        build_stub_release(
            release_home_leak,
            self.tmp / "tracker_home_leak.txt",
            aux_log_line="leaked path /home/someoneelse/secrets.txt",
        )
        res_home = run_live_check(
            release_home_leak,
            tmpdir_under_home,
            "--denylist",
            self.clean_denylist,
            "--timeout",
            "10",
            "--poll-interval",
            "0.05",
            home_override=fake_home,
            path_prefix=stub_bin,
        )
        self.assertEqual(res_home.returncode, 1, res_home.stdout + res_home.stderr)
        self.assertIn("home_path", res_home.stdout + res_home.stderr)

        owner_term = "OtherOwnerSecretXYZ"
        denylist = self.tmp / "denylist_c.txt"
        denylist.write_text(f"{owner_term}\n", encoding="utf-8")
        release_owner_leak = self.tmp / "release_owner_leak"
        build_stub_release(
            release_owner_leak,
            self.tmp / "tracker_owner_leak.txt",
            aux_log_line=f"leaked owner {owner_term}",
        )
        res_owner = run_live_check(
            release_owner_leak,
            tmpdir_under_home,
            "--denylist",
            denylist,
            "--timeout",
            "10",
            "--poll-interval",
            "0.05",
            home_override=fake_home,
            path_prefix=stub_bin,
        )
        self.assertEqual(res_owner.returncode, 1, res_owner.stdout + res_owner.stderr)
        self.assertIn("owner_denylist", res_owner.stdout + res_owner.stderr)
        self.assertNotIn(owner_term, res_owner.stdout + res_owner.stderr)


class ReleaseShLiveCheckGateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="test_release_gate_"))
        self.fake_root = self.tmp / "root"
        (self.fake_root / "scripts").mkdir(parents=True)
        self.out_dir = self.tmp / "out"
        self.out_dir.mkdir()
        self.tracker = self.tmp / "live_check_calls.txt"
        stub_live = self.fake_root / "scripts" / "live_check.py"
        stub_live.write_text(
            "import sys\n"
            f"with open({str(self.tracker)!r}, 'a', encoding='utf-8') as f:\n"
            "    f.write((sys.argv[1] if len(sys.argv) > 1 else '') + '\\n')\n",
            encoding="utf-8",
        )

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    @staticmethod
    def _parse_no_live_check_var(text: str) -> str | None:
        m = re.search(r"--no-live-check\)\s*([A-Za-z_][A-Za-z0-9_]*)=1\b", text)
        return m.group(1) if m else None

    @staticmethod
    def _extract_live_check_gate(text: str) -> str:
        lines = text.splitlines()
        scan_idx = max(i for i, line in enumerate(lines) if "scan_release.py" in line)
        sums_idx = next(i for i, line in enumerate(lines) if "SHA256SUMS" in line and ">" in line)
        subshell_idx = max(i for i in range(scan_idx + 1, sums_idx) if lines[i].strip() == "(")
        return "\n".join(lines[scan_idx + 1 : subshell_idx])

    def _run_gate(
        self,
        gate_block: str,
        *,
        no_live_check: int,
        no_aux: int,
        allow_dirty: int,
        no_live_check_var: str = "NO_LIVE_CHECK",
    ) -> subprocess.CompletedProcess[str]:
        script = "\n".join(
            [
                "set -euo pipefail",
                'die() { echo "release: $*" >&2; exit 1; }',
                f"ROOT={shlex.quote(str(self.fake_root))}",
                f"OUT={shlex.quote(str(self.out_dir))}",
                f"NO_AUX={no_aux}",
                f"ALLOW_DIRTY={allow_dirty}",
                f"NO_LIVE_CHECK={no_live_check}",
                f"{no_live_check_var}={no_live_check}",
                gate_block,
            ]
        )
        return subprocess.run(["bash", "-c", script], capture_output=True, text=True)

    def _populate_host_bundle(self):
        os_name, arch = host_os_arch()
        bin_dir = self.out_dir / f"{os_name}-{arch}"
        bin_dir.mkdir(parents=True, exist_ok=True)
        (bin_dir / "trellisd").write_text("stub", encoding="utf-8")
        (self.out_dir / f"aux-{os_name}-{arch}.tar").write_bytes(b"stub")

    def test_release_sh_syntax_and_no_live_check_flag_and_usage(self):
        syntax = subprocess.run(["bash", "-n", str(RELEASE_SH)], capture_output=True, text=True)
        self.assertEqual(syntax.returncode, 0, syntax.stdout + syntax.stderr)

        text = RELEASE_SH.read_text(encoding="utf-8")
        var_name = self._parse_no_live_check_var(text)
        self.assertIsNotNone(var_name, "scripts/release.sh must parse --no-live-check into a flag variable (e.g. NO_LIVE_CHECK=1)")
        self.assertRegex(text, rf"(?m)^{re.escape(var_name)}=0\b", f"scripts/release.sh must initialize {var_name}=0")

        help_res = subprocess.run(["bash", str(RELEASE_SH), "--help"], capture_output=True, text=True)
        self.assertEqual(help_res.returncode, 2, help_res.stdout + help_res.stderr)
        self.assertIn("--no-live-check", help_res.stdout + help_res.stderr)

    def test_release_sh_live_check_gate_skips_with_notice_when_no_live_check(self):
        text = RELEASE_SH.read_text(encoding="utf-8")
        var_name = self._parse_no_live_check_var(text)
        self.assertIsNotNone(var_name, "scripts/release.sh must parse --no-live-check into a flag variable")
        self._populate_host_bundle()
        gate_block = self._extract_live_check_gate(text)

        res = self._run_gate(
            gate_block,
            no_live_check=1,
            no_aux=0,
            allow_dirty=0,
            no_live_check_var=var_name,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertFalse(self.tracker.exists(), "live_check.py must not run when --no-live-check is set")
        lines = [line for line in (res.stdout + res.stderr).splitlines() if line.strip()]
        self.assertEqual(len(lines), 1, f"expected one-line skip notice, got: {lines}")
        self.assertIn("skip", lines[0].lower())
        self.assertIn("--no-live-check", lines[0])

    def test_release_sh_live_check_gate_skips_with_notice_when_no_aux(self):
        text = RELEASE_SH.read_text(encoding="utf-8")
        var_name = self._parse_no_live_check_var(text) or "NO_LIVE_CHECK"
        gate_block = self._extract_live_check_gate(text)

        res = self._run_gate(
            gate_block,
            no_live_check=0,
            no_aux=1,
            allow_dirty=0,
            no_live_check_var=var_name,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertFalse(self.tracker.exists(), "live_check.py must not run when --no-aux is set")
        lines = [line for line in (res.stdout + res.stderr).splitlines() if line.strip()]
        self.assertEqual(len(lines), 1, f"expected one-line skip notice, got: {lines}")
        self.assertIn("skip", lines[0].lower())
        self.assertIn("--no-aux", lines[0])

    def test_release_sh_live_check_gate_skips_with_notice_when_host_bundle_absent(self):
        text = RELEASE_SH.read_text(encoding="utf-8")
        var_name = self._parse_no_live_check_var(text) or "NO_LIVE_CHECK"
        gate_block = self._extract_live_check_gate(text)
        (self.out_dir / "other-arch").mkdir(parents=True)
        (self.out_dir / "other-arch" / "trellisd").write_text("stub", encoding="utf-8")

        res = self._run_gate(
            gate_block,
            no_live_check=0,
            no_aux=0,
            allow_dirty=0,
            no_live_check_var=var_name,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertFalse(self.tracker.exists(), "live_check.py must not run when host bundle is absent")
        lines = [line for line in (res.stdout + res.stderr).splitlines() if line.strip()]
        self.assertEqual(len(lines), 1, f"expected one-line cross-build skip notice, got: {lines}")
        self.assertIn("skip", lines[0].lower())
        self.assertIn("live check", lines[0].lower())

    def test_release_sh_live_check_gate_runs_even_with_allow_dirty(self):
        text = RELEASE_SH.read_text(encoding="utf-8")
        var_name = self._parse_no_live_check_var(text) or "NO_LIVE_CHECK"
        gate_block = self._extract_live_check_gate(text)
        self.assertNotIn("ALLOW_DIRTY", gate_block, "ALLOW_DIRTY must never disable the live check")
        self._populate_host_bundle()

        res = self._run_gate(
            gate_block,
            no_live_check=0,
            no_aux=0,
            allow_dirty=1,
            no_live_check_var=var_name,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertTrue(self.tracker.exists(), "live_check.py must run when host bundle is present even with ALLOW_DIRTY=1")
        calls = [line for line in self.tracker.read_text(encoding="utf-8").splitlines() if line.strip()]
        self.assertEqual(calls, [str(self.out_dir)])


if __name__ == "__main__":
    unittest.main()
