#!/usr/bin/env python3
"""
live_check.py -- V2 release live check on an empty machine (research/v1.1-memory-skills/05-v1.1.1-design.md D10).

Reuses the live_check, free_port, minimal-env, and 0/1/3 profile matrix pattern from VAOS:
  - /home/ngom/mission-control/scripts/export_release.py (live_check, free_port)

Unpacks a staged dist/<version> bundle (core binary, policy, aux-<os>-<arch>.tar) into an isolated temp root outside
$HOME with an empty HOME and state directory, boots trellisd serve and aux-node on free ports/sockets with 0, 1, and 3
agent profiles, waits up to 60 s for `trellisd doctor --json` to report ok, stops both processes, masks host/temp-base
values in a scratch copy of the temp state and logs, scans that scratch copy with scripts/scan_release.py (failing on
any generic leak or owner denylist hit), and always removes the temp dirs.

Usage:
    python3 -I scripts/live_check.py <release_dir> [--denylist FILE] [--timeout SECONDS] [--poll-interval SECONDS]

Exit codes:
    0  all profile cases booted, passed doctor --json, and passed the leak scan
    1  boot, doctor, or leak scan failed (names the failing profile count)
    2  usage or missing release directory / artifact error
"""

import argparse
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
SCAN_RELEASE = SCRIPTS_DIR / "scan_release.py"
MASK_TOKEN = "<LIVE_CHECK_HOST>"

PROFILE_CASES = [
    ("0 profiles", []),
    ("1 profile", ["alpha"]),
    ("3 profiles", ["alpha", "beta-bot", "gamma"]),
]

DEFAULT_TIMEOUT_S = 60.0
DEFAULT_POLL_INTERVAL_S = 0.5
SERVE_READY_WAIT_S = 10.0


def host_os_arch():
    system = platform.system().lower()
    os_name = {"linux": "linux", "darwin": "darwin", "windows": "windows"}.get(system, system)
    machine = platform.machine().lower()
    arch_name = {
        "x86_64": "amd64",
        "amd64": "amd64",
        "aarch64": "arm64",
        "arm64": "arm64",
    }.get(machine, machine)
    return os_name, arch_name


def parse_target(target_str):
    if not target_str:
        return host_os_arch()
    if "/" not in target_str:
        raise ValueError(f"bad --target {target_str!r} (expected os/arch)")
    os_name, arch_name = target_str.split("/", 1)
    return os_name.strip().lower(), arch_name.strip().lower()


def free_port():
    """Bind an ephemeral loopback TCP port and return its port number."""
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def safe_extract_tar(tar_path, dest_dir):
    dest_root = os.path.abspath(dest_dir)
    with tarfile.open(tar_path, "r:*") as tf:
        for member in tf.getmembers():
            rel = os.path.normpath(member.name)
            if rel.startswith("..") or os.path.isabs(rel):
                raise ValueError(f"unsafe path in {tar_path}: {member.name}")
            target = os.path.abspath(os.path.join(dest_root, rel))
            if target != dest_root and not target.startswith(dest_root + os.sep):
                raise ValueError(f"unsafe path escape in {tar_path}: {member.name}")
        if hasattr(tarfile, "data_filter"):
            tf.extractall(dest_root, filter="data")
        else:
            tf.extractall(dest_root)


def write_case_configs(config_dir, aux_config_dir, profiles, port):
    os.makedirs(config_dir, exist_ok=True)
    os.makedirs(aux_config_dir, exist_ok=True)

    core_toml = os.path.join(config_dir, "core.toml")
    with open(core_toml, "w", encoding="utf-8") as f:
        f.write("# live_check isolated core config\n")

    sandbox_toml = os.path.join(config_dir, "sandbox.toml")
    with open(sandbox_toml, "w", encoding="utf-8") as f:
        f.write('schema_version = 1\n\n[linux]\nmode = "auto"\n')

    aux_toml = os.path.join(aux_config_dir, "aux.toml")
    with open(aux_toml, "w", encoding="utf-8") as f:
        f.write(f"[minion_pages]\nport = {port}\n")

    agents_dir = os.path.join(aux_config_dir, "agents")
    os.makedirs(agents_dir, exist_ok=True)
    for name in profiles:
        profile_path = os.path.join(agents_dir, f"{name}.toml")
        with open(profile_path, "w", encoding="utf-8") as f:
            f.write(
                'persona = "Live check agent profile."\n'
                'role = "worker"\n'
                'model = "anthropic/claude-sonnet-4-5"\n'
                'toolsets = ["memory", "history"]\n'
            )

    return core_toml, sandbox_toml


def stop_proc(proc):
    if proc is None or proc.poll() is not None:
        return
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)


def wait_for_serve_ready(serve_proc, serve_log_path, deadline, label):
    wait_cap = min(deadline, time.monotonic() + SERVE_READY_WAIT_S)
    while time.monotonic() < wait_cap:
        if serve_proc.poll() is not None:
            return f"{label}: trellisd serve exited early with code {serve_proc.returncode}"
        try:
            with open(serve_log_path, "r", encoding="utf-8", errors="replace") as f:
                if "READY" in f.read():
                    return None
        except OSError:
            pass
        time.sleep(0.05)
    return None


def check_doctor_once(doctor_cmd, env, profiles):
    try:
        res = subprocess.run(
            doctor_cmd,
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )
    except subprocess.TimeoutExpired:
        return False, "trellisd doctor --json timed out"
    except OSError as err:
        return False, f"trellisd doctor --json failed to run: {err}"

    try:
        rep = json.loads(res.stdout)
    except json.JSONDecodeError:
        detail = (res.stderr or res.stdout or "").strip().splitlines()
        snippet = detail[-1] if detail else f"exit {res.returncode}, non-JSON stdout"
        return False, snippet

    if res.returncode != 0 or not isinstance(rep, dict) or rep.get("ok") is not True:
        failed = [
            f"{c.get('name')}: {c.get('detail')}"
            for c in (rep.get("checks") or [])
            if isinstance(c, dict) and not c.get("ok")
        ]
        detail = "; ".join(failed) if failed else f"exit={res.returncode} ok={rep.get('ok')}"
        return False, detail

    aux_rep = rep.get("aux")
    if isinstance(aux_rep, dict) and isinstance(aux_rep.get("agents"), list):
        found = {a.get("agent") for a in aux_rep["agents"] if isinstance(a, dict)}
        missing = [p for p in profiles if p not in found]
        if missing:
            return False, f"doctor aux.agents missing profile(s): {', '.join(missing)}"

    return True, "ok"


def _is_under_dir(candidate, parent_dir):
    """Return True when candidate equals or sits inside parent_dir."""
    for norm in (os.path.abspath, os.path.realpath):
        try:
            if Path(norm(candidate)).is_relative_to(Path(norm(parent_dir))):
                return True
        except (OSError, ValueError):
            continue
    return False


def temp_root_outside_home():
    """Return a temp root outside $HOME; fall back to /tmp when TMPDIR is under $HOME."""
    candidate = tempfile.gettempdir()
    home_dir = os.environ.get("HOME", "").strip()
    if home_dir and _is_under_dir(candidate, home_dir):
        if os.path.isdir("/tmp") and not _is_under_dir("/tmp", home_dir):
            return "/tmp"
    return candidate


def tailscale_host_values():
    """Return Self.DNSName and Self.HostName from `tailscale status --json`, ignoring errors if absent."""
    try:
        res = subprocess.run(
            ["tailscale", "status", "--json"],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    if res.returncode != 0 or not res.stdout:
        return []
    try:
        data = json.loads(res.stdout)
    except (ValueError, TypeError):
        return []
    self_info = data.get("Self") if isinstance(data, dict) else None
    if not isinstance(self_info, dict):
        return []
    values = []
    for key in ("DNSName", "HostName"):
        raw = self_info.get(key)
        if isinstance(raw, str):
            val = raw.strip()
            if val:
                values.append(val)
            stripped = val.rstrip(".")
            if stripped and stripped != val:
                values.append(stripped)
    return values


def collect_host_mask_values(temp_base=None):
    """Collect (path_values, host_values) belonging to the check itself and the running host."""
    path_values = []
    if temp_base:
        for val in (str(temp_base), os.path.abspath(temp_base), os.path.realpath(temp_base)):
            cleaned = val.rstrip(os.sep) if len(val) > 1 else val
            for item in (val, cleaned):
                if item and item not in path_values:
                    path_values.append(item)

    host_values = []
    candidates = []
    try:
        candidates.append(socket.gethostname())
    except OSError:
        pass
    candidates.extend(tailscale_host_values())
    for raw in candidates:
        if isinstance(raw, str):
            val = raw.strip()
            if val and val not in host_values:
                host_values.append(val)

    path_values.sort(key=len, reverse=True)
    host_values.sort(key=len, reverse=True)
    return path_values, host_values


def mask_tree(root_dir, path_values, host_values):
    """Replace host and temp-base values with MASK_TOKEN in UTF-8 text files under root_dir."""
    path_flags = re.IGNORECASE if os.name == "nt" else 0
    path_rx = re.compile("|".join(re.escape(v) for v in path_values), path_flags) if path_values else None
    host_rx = re.compile("|".join(re.escape(v) for v in host_values), re.IGNORECASE) if host_values else None
    if path_rx is None and host_rx is None:
        return

    for dirpath, _dirnames, filenames in os.walk(root_dir):
        for name in filenames:
            full = os.path.join(dirpath, name)
            if os.path.islink(full) or not os.path.isfile(full):
                continue
            try:
                with open(full, "r", encoding="utf-8", errors="strict") as f:
                    text = f.read()
            except (UnicodeDecodeError, OSError):
                continue
            masked = text
            if path_rx is not None:
                masked = path_rx.sub(lambda _: MASK_TOKEN, masked)
            if host_rx is not None:
                masked = host_rx.sub(lambda _: MASK_TOKEN, masked)
            if masked != text:
                try:
                    with open(full, "w", encoding="utf-8") as f:
                        f.write(masked)
                except PermissionError:
                    os.chmod(full, os.stat(full).st_mode | 0o200)
                    with open(full, "w", encoding="utf-8") as f:
                        f.write(masked)


def scan_temp_runtime(runtime_dir, denylist_path, label, temp_base=None):
    if not SCAN_RELEASE.is_file():
        return f"{label}: missing leak scanner at {SCAN_RELEASE}"
    path_values, host_values = collect_host_mask_values(temp_base)
    scratch_root = tempfile.mkdtemp(prefix="trellis-scan-", dir=temp_root_outside_home())
    try:
        scratch_runtime = os.path.join(scratch_root, "runtime")
        shutil.copytree(runtime_dir, scratch_runtime, symlinks=True)
        mask_tree(scratch_runtime, path_values, host_values)
        cmd = [sys.executable, "-I", str(SCAN_RELEASE), scratch_runtime]
        if denylist_path is not None:
            cmd.extend(["--denylist", denylist_path])
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode != 0:
            out = (res.stdout or res.stderr or "").strip()
            return f"{label}: temp state/logs failed leak scan:\n{out}"
        return None
    finally:
        shutil.rmtree(scratch_root, ignore_errors=True)


def run_case(release_dir, os_name, arch_name, label, profiles, denylist_path, timeout_s, poll_interval_s):
    plat = f"{os_name}-{arch_name}"
    exe_ext = ".exe" if os_name == "windows" else ""
    src_trellisd = os.path.join(release_dir, plat, f"trellisd{exe_ext}")
    src_aux_tar = os.path.join(release_dir, f"aux-{plat}.tar")
    src_policy = os.path.join(release_dir, "policy")

    if not os.path.isfile(src_trellisd):
        return f"{label}: missing core binary {src_trellisd}"
    if not os.path.isfile(src_aux_tar):
        return f"{label}: missing aux bundle {src_aux_tar}"

    base = tempfile.mkdtemp(prefix="trellis-live-", dir=temp_root_outside_home())
    serve_proc = None
    aux_proc = None
    serve_log_f = None
    aux_log_f = None

    try:
        empty_home = os.path.join(base, "home")
        bin_dir = os.path.join(base, "bin")
        aux_bundle = os.path.join(base, "aux-bundle")
        policy_dir = os.path.join(base, "policy")
        config_dir = os.path.join(base, "config")
        aux_config_dir = os.path.join(config_dir, "aux")
        sock_dir = os.path.join(base, "s")
        tmp_sub = os.path.join(base, "tmp")

        runtime_dir = os.path.join(base, "runtime")
        state_dir = os.path.join(runtime_dir, "state")
        aux_state_dir = os.path.join(runtime_dir, "aux-state")
        homes_dir = os.path.join(runtime_dir, "agents")
        ws_dir = os.path.join(runtime_dir, "ws")
        archive_dir = os.path.join(runtime_dir, "archive")
        logs_dir = os.path.join(runtime_dir, "logs")

        for d in (
            empty_home, bin_dir, aux_bundle, config_dir, aux_config_dir,
            sock_dir, tmp_sub, runtime_dir, state_dir, aux_state_dir,
            homes_dir, ws_dir, archive_dir, logs_dir,
        ):
            os.makedirs(d, exist_ok=True)

        trellisd_exe = os.path.join(bin_dir, f"trellisd{exe_ext}")
        shutil.copy2(src_trellisd, trellisd_exe)
        if os_name != "windows":
            os.chmod(trellisd_exe, 0o755)

        if os.path.isdir(src_policy):
            shutil.copytree(src_policy, policy_dir)

        safe_extract_tar(src_aux_tar, aux_bundle)
        node_exe = os.path.join(aux_bundle, f"node{exe_ext}")
        if not os.path.isfile(node_exe):
            return f"{label}: unpacked aux bundle missing {node_exe}"
        if os_name != "windows":
            os.chmod(node_exe, 0o755)

        # M8 (v1.2.0): aux runs from the stripped copy under node_modules/@trellis (the bundle has no packages/ dir)
        aux_main = os.path.join(aux_bundle, "node_modules", "@trellis", "aux-node", "src", "main.js")
        if not os.path.isfile(aux_main):
            return f"{label}: unpacked aux bundle missing node_modules/@trellis/aux-node/src/main.js"

        port = free_port()
        core_toml, sandbox_toml = write_case_configs(config_dir, aux_config_dir, profiles, port)

        core_sock = os.path.join(sock_dir, "core.sock")
        admin_sock = os.path.join(sock_dir, "admin.sock")
        aux_sock = os.path.join(sock_dir, "aux.sock")
        pane_sock = os.path.join(sock_dir, "pane.sock")

        env = {
            "PATH": bin_dir + os.pathsep + "/usr/local/bin:/usr/bin:/bin",
            "HOME": empty_home,
            "XDG_CONFIG_HOME": os.path.join(empty_home, ".config"),
            "XDG_DATA_HOME": os.path.join(empty_home, ".local", "share"),
            "XDG_STATE_HOME": os.path.join(empty_home, ".local", "state"),
            "TMPDIR": tmp_sub,
            "LANG": "C.UTF-8",
            "PORT": str(port),
            "TRELLIS_AUX_CONFIG": aux_config_dir,
            "TRELLIS_AUX_STATE": aux_state_dir,
            "TRELLIS_AUX_SOCKET": aux_sock,
            "TRELLIS_PANE_SOCKET": pane_sock,
        }
        if os_name == "windows":
            for k in ("SystemRoot", "COMSPEC", "PATHEXT", "WINDIR"):
                if k in os.environ:
                    env[k] = os.environ[k]

        serve_log_path = os.path.join(logs_dir, "trellisd.log")
        aux_log_path = os.path.join(logs_dir, "aux.log")
        serve_log_f = open(serve_log_path, "w", encoding="utf-8")
        aux_log_f = open(aux_log_path, "w", encoding="utf-8")

        serve_cmd = [
            trellisd_exe, "serve",
            "--ledger", os.path.join(state_dir, "ledger.db"),
            "--socket", core_sock,
            "--admin-socket", admin_sock,
            "--state-dir", state_dir,
            "--core-config", core_toml,
            "--homes-dir", homes_dir,
            "--workspaces-dir", ws_dir,
            "--isolation", "off",
            "--node", node_exe,
        ]
        if os.path.isdir(policy_dir):
            serve_cmd.extend(["--policy", policy_dir])

        serve_proc = subprocess.Popen(
            serve_cmd,
            cwd=base,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=serve_log_f,
            stderr=subprocess.STDOUT,
        )

        deadline = time.monotonic() + timeout_s
        early_err = wait_for_serve_ready(serve_proc, serve_log_path, deadline, label)
        if early_err:
            return early_err

        aux_cmd = [
            node_exe, aux_main,
            "--socket", core_sock,
            "--aux-socket", aux_sock,
            "--aux-config", aux_config_dir,
            "--aux-state", aux_state_dir,
        ]
        aux_proc = subprocess.Popen(
            aux_cmd,
            cwd=aux_bundle,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=aux_log_f,
            stderr=subprocess.STDOUT,
        )

        doctor_cmd = [
            trellisd_exe, "doctor", "--json",
            "--config", sandbox_toml,
            "--state-dir", state_dir,
            "--homes-dir", homes_dir,
            "--workspaces-dir", ws_dir,
            "--archive-dir", archive_dir,
            "--core-config", core_toml,
            "--admin-socket", admin_sock,
            "--aux-config", aux_config_dir,
            "--aux-socket", aux_sock,
        ]

        last_detail = "no doctor attempt completed"
        doctor_ok = False
        while True:
            if serve_proc.poll() is not None:
                return f"{label}: trellisd serve exited early with code {serve_proc.returncode}"
            if aux_proc.poll() is not None:
                return f"{label}: aux-node exited early with code {aux_proc.returncode}"

            ok, detail = check_doctor_once(doctor_cmd, env, profiles)
            if ok:
                doctor_ok = True
                break
            last_detail = detail

            now = time.monotonic()
            if now >= deadline:
                break
            time.sleep(min(poll_interval_s, max(0.01, deadline - now)))

        if not doctor_ok:
            return f"{label}: trellisd doctor --json failed after {timeout_s:g}s: {last_detail}"

        stop_proc(aux_proc)
        aux_proc = None
        stop_proc(serve_proc)
        serve_proc = None

        for fh in (aux_log_f, serve_log_f):
            if fh is not None:
                fh.flush()
                fh.close()
        aux_log_f = None
        serve_log_f = None

        scan_err = scan_temp_runtime(runtime_dir, denylist_path, label, temp_base=base)
        if scan_err:
            return scan_err

        print(f"live_check: {label} OK (port={port})", flush=True)
        return None
    finally:
        stop_proc(aux_proc)
        stop_proc(serve_proc)
        for fh in (aux_log_f, serve_log_f):
            if fh is not None:
                try:
                    fh.close()
                except OSError:
                    pass
        shutil.rmtree(base, ignore_errors=True)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Unpack and boot a staged release bundle on an empty temp root with 0, 1, and 3 agent profiles."
    )
    parser.add_argument("release_dir", help="Staged release directory (e.g. dist/<version>)")
    parser.add_argument("--denylist", default=None, help="External owner denylist file passed to scan_release.py")
    parser.add_argument("--timeout", type=float, default=DEFAULT_TIMEOUT_S, help="Doctor readiness timeout in seconds (default 60)")
    parser.add_argument("--poll-interval", type=float, default=DEFAULT_POLL_INTERVAL_S, help="Doctor poll interval in seconds (default 0.5)")
    parser.add_argument("--target", default=None, help="Target os/arch override (default: current host)")
    args = parser.parse_args(argv)

    release_dir = os.path.abspath(args.release_dir)
    if not os.path.isdir(release_dir):
        print(f"live_check: not a directory: {release_dir}", file=sys.stderr)
        return 2
    if args.timeout <= 0 or args.poll_interval <= 0:
        print("live_check: --timeout and --poll-interval must be positive", file=sys.stderr)
        return 2

    try:
        os_name, arch_name = parse_target(args.target)
    except ValueError as err:
        print(f"live_check: {err}", file=sys.stderr)
        return 2

    denylist = os.path.expanduser(args.denylist) if args.denylist is not None else None
    for label, profiles in PROFILE_CASES:
        err = run_case(
            release_dir,
            os_name,
            arch_name,
            label,
            profiles,
            denylist,
            args.timeout,
            args.poll_interval,
        )
        if err:
            print(f"live_check: FAILED ({err})", file=sys.stderr)
            return 1

    print(f"live_check: PASS ({len(PROFILE_CASES)} profile cases clean)", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
