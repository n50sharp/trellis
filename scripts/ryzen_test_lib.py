#!/usr/bin/env python3
"""Pure parts of the Ryzen test runner (scripts/ryzen-test.sh). v1.2.0 T7, R209 (Cheng 12 Dec 2026: lighter,
systematic testing). Nothing in the library reads a file or runs a command: the shell script does the ssh, tar,
scp and the package loop, and calls this for the argument check, the ordered plan and the one 'testrun' summary line.

Library (no I/O):  go_step, pick_go, go_fast_script (v1.2.0 T11; they read only the tier map next to this file),
                   parse_args, plan, parse_live, overhead_seconds, parse_sampler, format_testrun,
                   format_testrun_error, parse_testrun,
                   warm_plan, install_needed, warm_name, valid_sha, manifest        (v1.2.0 T10, warm tree)
                   cap_args, node_shim, idle_wait, run_locked                       (v1.2.0 T9, load cap)
Command line (the only I/O, for the shell script):
  args <worktree> [package ...]      prints  W='...'  and  PKGS='...'  for the shell to eval (exit 2 on a bad call)
  go-pick <changed-file> <package>... prints the package names with 'go-fast' turned into 'go' when the change needs it
  go-fast-script <changed-file>      prints the shell block of the fast Go step for the runner's remote script (T11)
  plan [package ...]                 prints one step per line: prep, pkg <name> ..., teardown
  testrun <sha> <stamped-live-file> [sampler-file]
                                     prints the 'testrun' line (exit 1 and an 'error=' line when the run cannot be read)
  warm-plan <sent|-> <head> <yes|no> <changed-file> <deleted-file>
                                     prints 'warm <n> files' or 'full <reason>' (is the last sent commit an ancestor: yes|no)
  install-needed <changed-file>      exit 0 when pnpm install must run (lockfile or vendor changed), exit 1 when not
  warm-name <branch>                 prints the folder name of the branch's warm tree under ~/kheira-ci/warm/
  valid-sha <text>                   exit 0 when the text is a full 40-character commit hash
  manifest                           reads 'git ls-tree -r -l HEAD' on stdin, prints 'size<TAB>path' per file (no docs/)
  cap                                prints NODE_CAP, GO_CAP and NICE for the shell to eval (T9)
  node-shim <real-node>              prints the 'node' wrapper that adds --test-concurrency to 'node --test' (T9)
  guard <lock-file> -- <command ...> runs on Ryzen inside WSL: waits for the one-run-at-a-time lock, waits for an idle
                                     host, prints '=== RUNNING', runs the command, frees the lock (exit 5: lock never came)

Load cap (T9, R209: one run took all 24 cores and 6.3 GB): node --test runs 4 test files at once (a 'node' shim, because
node 26 refuses --test-concurrency in NODE_OPTIONS), go test / vet use -p 4, the whole remote command runs under nice -n 10,
one run at a time holds ~/kheira-ci/.testrun.lock (a second caller waits and says so on the live log), and before it
starts the run waits (30 s steps, at most 10 min, then runs anyway and says so) until the host is under 25 % CPU for
two samples in a row.

Go step (T11, R209): 'go' is always the full step (gofmt on all of core, vet linux and windows, go test). 'go-fast' is
gofmt on the changed core files plus go vet linux. A 'go-fast' request becomes 'go' when the change since main touches
core/, a file go test reads outside core (GO_ALSO_READS: the build tags, the Node signer) or a folder both sides read (the
tier map's shared lane), when nothing is known about the change,
or when every package was asked for.

Warm tree (T10, R209): Ryzen keeps ~/kheira-ci/warm/<branch>/ with a .sent-commit file. When that commit is an ancestor
of the commit under test, only `git diff --name-only <sent>..HEAD` (and the deleted paths) travel; the lockfile and
auxiliary/vendor decide whether `pnpm install` runs again. Stamped live lines also carry '=== SENT <kb> <full|warm|cold>'.

Stamped live lines are the runner's live-log lines with the host's HH:MM:SS in front, for example
  09:44:11 [c1d2e4cd88] === PKG go           09:46:42 [c1d2e4cd88] ℹ pass 45         09:50:41 ===== 09:50:41 c1d2e4cd88 done: rc=0
The first line starts the run, the first '=== PKG' line ends the overhead, a package ends where the next one starts
(or at '=== TEARDOWN', or at the done line), the 'done: rc=' line ends the run.
"""
import fcntl
import hashlib
import importlib.util
import os
import re
import shlex
import subprocess
import sys
import time
from dataclasses import dataclass, field

DEFAULT_PACKAGES = ["mission", "aux-node", "tools", "browser-ext", "pane", "fleet"]
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
_STAMP = re.compile(r"^(\d\d):(\d\d):(\d\d) (.*)$")
_PKG = re.compile(r"^(?:\[[^\]]*\] )?=== PKG (\S+)\s*$")
_TEARDOWN = re.compile(r"^(?:\[[^\]]*\] )?=== TEARDOWN\s*$")
_COUNT = re.compile(r"^(?:\[[^\]]*\] )?ℹ (pass|fail) (\d+)\s*$")
_HEAD = re.compile(r"^=+ .*Ryzen test run (\S+)")
_SENT = re.compile(r"^(?:\[[^\]]*\] )?=== SENT (\d+) (full|warm|cold)\s*$")
_SHA = re.compile(r"^[0-9a-f]{40}$")
_WAITING = re.compile(r"^(?:\[[^\]]*\] )?=== WAITING\b")
_RUNNING = re.compile(r"^(?:\[[^\]]*\] )?=== RUNNING\b")
_DONE = re.compile(r"^=+ (?:.* )?(\S+) done: rc=(-?\d+)")


class ArgError(Exception):
    """The runner was called wrongly."""


class RunIncomplete(Exception):
    """The run output has no start, no package or no end line, so no honest numbers can be made from it."""


class SummaryMissing(Exception):
    """A package printed no pass/fail summary: its seconds would be a guess, so the run is refused."""


@dataclass
class Args:
    worktree: str
    packages: list


@dataclass
class PackageRow:
    name: str
    start: int
    end: int
    passed: int
    failed: int

    @property
    def seconds(self):
        return self.end - self.start


@dataclass
class LiveRun:
    start: int
    end: int
    rc: int
    sha: str
    packages: list = field(default_factory=list)
    teardown_start: int = None
    sent_kb: int = None   # kilobytes copied to Ryzen in this run (all tries added up); None = the run did not say
    mode: str = None      # how the last copy was made: full (whole tree), warm (changed files only), cold (own folder)
    wait_seconds: int = 0  # T9: seconds spent waiting for the lock or for an idle host (first WAITING to RUNNING)

    @property
    def total_seconds(self):
        return self.end - self.start

    @property
    def teardown_seconds(self):
        return 0 if self.teardown_start is None else self.end - self.teardown_start


def parse_args(argv):
    if not argv or not argv[0]:
        raise ArgError("usage: ryzen-test.sh <git-dir-or-worktree> [package ...]")
    pkgs = list(argv[1:]) or list(DEFAULT_PACKAGES)
    for p in pkgs:
        if not _NAME.match(p):
            raise ArgError("bad package name: %r (letters, digits, - _ . only)" % p)
    return Args(argv[0], pkgs)


def plan(packages):
    """Ordered steps of one run: prep (pack, copy, unpack, install), one pkg step each, teardown."""
    return [("prep", None)] + [("pkg", p) for p in packages] + [("teardown", None)]


def _seconds(h, m, s):
    return int(h) * 3600 + int(m) * 60 + int(s)


def parse_live(lines):
    """Stamped live lines -> LiveRun with one PackageRow per '=== PKG' block. Times wrap over midnight."""
    day, prev = 0, None

    def stamp(h, m, s):
        nonlocal day, prev
        t = _seconds(h, m, s) + day
        if prev is not None and t < prev:
            day += 86400
            t += 86400
        prev = t
        return t

    start = end = rc = sha = None
    teardown = None
    sent_kb, mode = None, None
    wait_from, waited = None, 0
    blocks = []  # [name, start, pass, fail, seen_summary]
    for raw in lines:
        m = _STAMP.match(raw.rstrip("\r\n"))
        if not m:
            continue
        t = stamp(*m.group(1, 2, 3))
        text = m.group(4)
        if start is None:
            start = t
        h = _HEAD.match(text)
        if h:
            sha = h.group(1)
        d = _DONE.match(text)
        if d:
            end, rc, sha = t, int(d.group(2)), sha or d.group(1)
            continue
        if _TEARDOWN.match(text):
            teardown = t
            continue
        if _WAITING.match(text):
            wait_from = t if wait_from is None else wait_from
            continue
        if _RUNNING.match(text):
            if wait_from is not None:
                waited += t - wait_from
            wait_from = None
            continue
        sm = _SENT.match(text)
        if sm:
            sent_kb, mode = (sent_kb or 0) + int(sm.group(1)), sm.group(2)
            continue
        p = _PKG.match(text)
        if p:
            blocks.append({"name": p.group(1), "start": t, "pass": 0, "fail": 0, "seen": False})
            continue
        c = _COUNT.match(text)
        if c and blocks:
            blocks[-1]["seen"] = True
            blocks[-1]["pass" if c.group(1) == "pass" else "fail"] += int(c.group(2))
    if start is None:
        raise RunIncomplete("the run output is empty")
    if not blocks:
        raise RunIncomplete("the run has no package: it stopped before the first one (install or copy failed)")
    if end is None:
        raise RunIncomplete("the run has no 'done' line: it was stopped or is still running")
    rows = []
    for i, b in enumerate(blocks):
        if not b["seen"]:
            raise SummaryMissing("package %s has no test summary line" % b["name"])
        if i + 1 < len(blocks):
            stop = blocks[i + 1]["start"]
        else:
            stop = teardown if teardown is not None else end
        rows.append(PackageRow(b["name"], b["start"], stop, b["pass"], b["fail"]))
    return LiveRun(start, end, rc, sha or "", rows, teardown, sent_kb, mode, waited)


def overhead_seconds(run):
    """Seconds from the start of the run (pack, copy, unpack, install) to the first package."""
    if not run.packages:
        raise RunIncomplete("no package, so no overhead")
    return run.packages[0].start - run.start - run.wait_seconds   # waiting for the lock / an idle host is not overhead


def parse_sampler(lines):
    """Sampler lines 'HH:MM:SS cpu=<n> freemb=<n> ...' -> (peak host CPU %, lowest free MB); (None, None) if empty."""
    cpu = free = None
    for l in lines:
        if l.startswith("#"):
            continue
        c = re.search(r"\bcpu=(\d+)", l)
        f = re.search(r"\bfreemb=(\d+)", l)
        if c:
            cpu = max(cpu or 0, int(c.group(1)))
        if f:
            free = int(f.group(1)) if free is None else min(free, int(f.group(1)))
    return cpu, free


def format_testrun(sha, run, peak_cpu, min_free_mb):
    tests = sum(p.seconds for p in run.packages)
    na = lambda v: "na" if v is None else str(v)
    head = "testrun sha=%s total_s=%d overhead_s=%d tests_s=%d teardown_s=%d peak_cpu=%s min_free_mb=%s" % (
        sha, run.total_seconds, overhead_seconds(run), tests, run.teardown_seconds, na(peak_cpu), na(min_free_mb))
    if run.sent_kb is not None:
        head += " sent_kb=%d mode=%s" % (run.sent_kb, run.mode)
    if run.wait_seconds:
        head += " waited_s=%d" % run.wait_seconds
    return head + " " + " ".join("%s:%d" % (p.name, p.seconds) for p in run.packages)


def format_testrun_error(sha, reason):
    return "testrun sha=%s error=%s" % (sha, reason.replace("\n", " "))


def parse_testrun(line):
    """The 'testrun' line (with or without the live log's '[sha] ' prefix) back into numbers."""
    line = re.sub(r"^\[[^\]]*\] ", "", line.strip())
    if not line.startswith("testrun "):
        raise ValueError("not a testrun line: %r" % line)
    body = line[len("testrun "):]
    out = {"packages": []}
    if " error=" in " " + body:
        sha, _, err = body.partition(" error=")
        out["sha"] = sha.replace("sha=", "")
        out["error"] = err
        return out
    for tok in body.split(" "):
        if "=" in tok:
            k, v = tok.split("=", 1)
            out[k] = v if k in ("sha", "mode") else (None if v == "na" else int(v))
        elif ":" in tok:
            n, s = tok.rsplit(":", 1)
            out["packages"].append((n, int(s)))
    return out


# ---- T11: the Go step split (R209) ----
def _tiers():
    """(scripts/test_tiers.py, its map): the one place that says which paths are core and which both sides read.
    Loaded only when asked: on Ryzen this library runs alone (guard), and -I keeps the script folder off sys.path."""
    spec = importlib.util.spec_from_file_location("test_tiers", os.path.join(os.path.dirname(os.path.abspath(__file__)), "test_tiers.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, mod.load_map()


# Files outside core/ that go test reads and the shared lane does not cover: the build tags, and the Node signer that
# core/internal/envelope/sign_interop_test.go runs.
# v1.5.0 renamed the source folder aux/ to auxiliary/. A branch cut before that is still tested with this copy: either name.
SOURCE_DIRS = ("auxiliary", "aux")
GO_ALSO_READS = ("scripts/go-tags.sh", *(d + "/scripts/sign-artifact.mts" for d in SOURCE_DIRS))


def go_step(changed_paths, all_packages=False):
    """Which Go step a change needs: 'go' (full) or 'go-fast'. Anything unknown means 'go'."""
    if all_packages or not changed_paths:
        return "go"
    try:
        tiers, m = _tiers()
        full = any(p in GO_ALSO_READS or tiers.lane_of(p, m)[0] in ("core", "shared") for p in changed_paths)
    except (OSError, ValueError, KeyError):
        return "go"
    return "go" if full else "go-fast"


def pick_go(packages, changed_paths):
    """The request with 'go-fast' resolved. Only 'go-fast' is ever changed: a request for 'go' stays the full step."""
    out = list(packages)
    if "go-fast" not in out:
        return out
    if "go" in out:   # the full step covers the fast one: never both
        return [p for p in out if p != "go-fast"]
    try:
        every = set(_tiers()[1]["packages"]) <= set(out)
    except (OSError, ValueError, KeyError):
        every = True
    step = go_step(changed_paths, every)
    return [step if p == "go-fast" else p for p in out]


def go_fast_script(go_flag, changed_paths):
    """Shell block for the runner's remote script ($R = the unpacked repo): gofmt on the changed core files, then go vet
    for linux. Prints the same 'ℹ pass/fail' lines as a package."""
    files = [p[len("core/"):] for p in changed_paths or [] if p.startswith("core/") and p.endswith(".go")]
    checks = []
    if files:   # a deleted file is in the change list but not in the tree
        checks.append('{ o=$(for g in %s; do [ ! -f "$g" ] || gofmt -l "$g" 2>&1; done); [ -z "$o" ] || { echo "gofmt: $o" | head -3; false; }; }'
                      % " ".join(shlex.quote(f) for f in files))
    checks.append('{ o=$(go vet %s -tags "$T" ./... 2>&1) || { echo "$o" | tail -3; false; }; }' % go_flag)
    body = "".join("  if %s; then n=$((n+1)); else f=1; fi\n" % c for c in checks)
    return ('(cd "$R/core" || { echo "ℹ pass 0"; echo "ℹ fail 1"; exit; }\n'
            '  T="$(bash ../scripts/go-tags.sh)"; f=0; n=0\n'
            + body +
            '  echo "ℹ pass $n"; echo "ℹ fail $f")\n')


# ---- T10: warm tree (no I/O: the shell runs git and ssh and passes the lists in) ----
MAX_DELTA_FILES = 3000   # past this a full archive is cheaper (and keeps the argument list of git archive short)


@dataclass
class WarmPlan:
    full: bool            # True: send the whole tree; False: send only `send` over the warm tree
    send: list            # changed files + deleted paths (the deleted ones are removed on Ryzen, not packed)
    deleted: list
    reason: str


def valid_sha(text):
    """A full commit hash: it goes into shell text and a file name, so nothing else is accepted."""
    return isinstance(text, str) and bool(_SHA.match(text))


def warm_plan(sent, head, changed_files, deleted_files, sent_is_ancestor=True):
    """What to send. `sent` = commit in Ryzen's .sent-commit (empty/None: no warm tree); `changed_files` = added,
    changed and type-changed paths of `git diff --no-renames <sent>..<head>`, `deleted_files` = its deleted paths
    (None for both when that diff could not be made); `sent_is_ancestor` = answer of
    `git merge-base --is-ancestor <sent> <head>` (False after a force-push or rebase)."""
    if not sent:
        return WarmPlan(True, [], [], "no warm tree on Ryzen yet")
    if not sent_is_ancestor:
        return WarmPlan(True, [], [], "the warm tree is from a commit that is not in this history (rebase or force-push)")
    if changed_files is None or deleted_files is None:
        return WarmPlan(True, [], [], "the changes since the warm tree could not be listed")
    changed, deleted = list(changed_files), list(deleted_files)
    if len(changed) + len(deleted) > MAX_DELTA_FILES:
        return WarmPlan(True, [], [], "%d files changed since the warm tree: a full copy is cheaper" % (len(changed) + len(deleted)))
    return WarmPlan(False, changed + deleted, deleted, "%d changed, %d deleted since %s" % (len(changed), len(deleted), sent[:10]))


def install_needed(changed_files):
    """pnpm install runs again only when the lockfile or auxiliary/vendor changed (a warm tree's store is resolved for its
    lockfile). None = the diff is unknown: install."""
    if changed_files is None:
        return True
    return any(f == d + "/pnpm-lock.yaml" or (f + "/").startswith(d + "/vendor/") for f in changed_files for d in SOURCE_DIRS)


def warm_name(branch):
    """Folder name for a branch under ~/kheira-ci/warm/: safe characters, plus a short hash so 'a/b' and 'a_b' differ."""
    b = (branch or "").strip()
    if b in ("", "HEAD"):
        return "detached"
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", b).lstrip(".-")[:60].replace("..", "_") or "branch"
    return "%s-%s" % (safe, hashlib.sha1(b.encode("utf-8")).hexdigest()[:6])


def manifest(ls_tree_lines):
    """`git ls-tree -r -l HEAD` lines -> 'size<TAB>path' for every file the runner unpacks (docs/ is never sent)."""
    out = []
    for l in ls_tree_lines:
        head, _, path = l.rstrip("\n").partition("\t")
        parts = head.split()
        if len(parts) != 4 or parts[1] != "blob" or not path:
            continue
        if path == "docs" or path.startswith("docs/"):
            continue
        out.append("%s\t%s" % (parts[3], path))
    return out


# ---- T9: load cap (R209). Nothing here is read from the host except through the injected functions ----
CONCURRENCY = 4          # test files at once (node) and packages at once (go)
NICE_LEVEL = 10
LOCK_FILE = "~/kheira-ci/.testrun.lock"   # on Ryzen, inside WSL; one run at a time
IDLE_BELOW = 25          # host CPU %: a sample under this is quiet
IDLE_SAMPLES = 2         # quiet samples in a row before a run starts
IDLE_STEP = 30           # seconds between samples
IDLE_MAX = 300           # seconds to wait for quiet at most, then run anyway (card: 10 min at most; the factory gate
                         # kills a card's accept command after 600 s, so the wait must leave room for the run itself)
LOCK_WAIT_MAX = 3600     # seconds to wait for the lock at most (about six runs ahead); then the run fails with a plain message
LOCK_POLL = 5


@dataclass
class Caps:
    node_flag: str   # added to every 'node --test'
    go_flag: str     # added to go test and go vet
    nice: str        # in front of the whole remote command


def cap_args(concurrency=CONCURRENCY, nice=NICE_LEVEL):
    return Caps("--test-concurrency=%d" % concurrency, "-p %d" % concurrency, "nice -n %d" % nice)


def node_shim(real_node, flag):
    """Text of a 'node' wrapper for the front of PATH on Ryzen. The package scripts say 'node --test src/*.test.ts' and
    may not be edited, and NODE_OPTIONS cannot carry --test-concurrency (node 26 exits 9), so the wrapper puts the flag
    after --test. A '--test' after the script name belongs to that script and is left alone."""
    return """#!/bin/bash
# written by ryzen-test.sh (T9): node --test runs a few test files at a time, not all 24 cores
real=%s
flag=%s
out=()
done=0
prev=
for a in "$@"; do
  out+=("$a")
  if [ $done = 0 ]; then
    case $prev in   # options that take the next word as their value (--import x.mjs): that word is not the script
      --import|-r|--require|--loader|--experimental-loader|--env-file|--conditions|-C) prev=; continue;;
    esac
    case $a in
      --test) out+=("$flag"); done=1;;
      -*) prev=$a;;
      *) done=1;;
    esac
  fi
done
exec "$real" "${out[@]}"
""" % (shlex.quote(real_node), shlex.quote(flag))


@dataclass
class IdleResult:
    idle: bool       # False: gave up at the deadline (the run goes ahead anyway)
    samples: int
    waited: float
    last: object = None


def idle_wait(sample, sleep=time.sleep, clock=time.monotonic, say=print, below=IDLE_BELOW, need=IDLE_SAMPLES,
              step=IDLE_STEP, deadline=IDLE_MAX):
    """Sample the host load until `need` samples in a row are under `below` %, one sample every `step` seconds, for at
    most `deadline` seconds. `sample()` returns the host CPU % or None when it cannot be read (then it does not wait:
    a broken meter must not hold a card). Says one line when it has to wait and one when it gives up."""
    t0 = clock()
    quiet = n = 0
    told = False
    while True:
        load = sample()
        n += 1
        if load is None:
            say("=== WAITING cannot read the host load: not waiting for an idle host")
            return IdleResult(True, n, clock() - t0, None)
        quiet = quiet + 1 if load < below else 0
        if quiet >= need:
            return IdleResult(True, n, clock() - t0, load)
        busy = load >= below
        waited = clock() - t0
        if waited >= deadline:
            say("=== WAITING Ryzen is still busy (%s%% CPU) after %d s: running anyway" % (load, round(waited)))
            return IdleResult(False, n, waited, load)
        if busy and not told:
            say("=== WAITING Ryzen is busy (%s%% CPU): waiting until it is under %d%% for %d samples (at most %d s)"
                % (load, below, need, deadline))
            told = True
        sleep(step)


def run_locked(lock_path, command, say=print, sleep=time.sleep, clock=time.monotonic, max_wait=LOCK_WAIT_MAX,
               poll=LOCK_POLL):
    """Hold an flock on `lock_path` while `command()` runs; a second caller waits (and says so once) instead of running.
    Returns (True, command's result) or (False, None) when the lock did not come within `max_wait` seconds. The lock
    goes with the file descriptor, so it is also free when the process dies."""
    parent = os.path.dirname(lock_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        t0, told = clock(), False
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                pass
            if not told:
                say("=== WAITING another test run is using Ryzen: waiting for it to finish (at most %d s)" % max_wait)
                told = True
            if clock() - t0 >= max_wait:
                return False, None
            sleep(poll)
        return True, command()
    finally:
        os.close(fd)


def host_load_percent(cmd=None):
    """Host CPU % (the whole Windows machine, all cores) from inside WSL via powershell.exe; None when unreadable.
    RT_LOAD_CMD (a shell command that prints the number) replaces it in tests."""
    cmd = cmd or os.environ.get("RT_LOAD_CMD") or (
        "powershell.exe -NoProfile -Command \"(Get-CimInstance Win32_Processor | Measure-Object -Property "
        "LoadPercentage -Average).Average\"")
    try:
        out = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=30).stdout.strip().splitlines()
        return int(float(out[-1].strip())) if out else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def _env_int(name, default):
    try:
        return int(os.environ[name])
    except (KeyError, ValueError):
        return default


def guard(lock_path, argv):
    """The remote entry point: lock, then idle, then the command. Prints the '=== WAITING' / '=== RUNNING' lines that
    ryzen-test.sh stamps (so the waiting is on the live log and not counted as overhead)."""
    def say(m):
        print(m, flush=True)

    def go():
        r = idle_wait(host_load_percent, say=say, step=_env_int("RT_IDLE_STEP", IDLE_STEP), deadline=_env_int("RT_IDLE_MAX", IDLE_MAX))
        print("=== RUNNING host %s" % ("idle" if r.idle else "still busy, running anyway"), flush=True)
        return subprocess.call(argv)
    ok, rc = run_locked(os.path.expanduser(lock_path), go, say=say, max_wait=_env_int("RT_LOCK_WAIT", LOCK_WAIT_MAX))
    if not ok:
        say("RYZEN_BUSY another test run kept Ryzen for more than %d s: not started" % _env_int("RT_LOCK_WAIT", LOCK_WAIT_MAX))
        return 5
    return rc


def _lines(path):
    with open(path, encoding="utf-8", errors="replace") as fh:
        return [l for l in fh.read().splitlines() if l]


def _read(path):
    with open(path, encoding="utf-8", errors="replace") as fh:
        return fh.read().splitlines()


def main(argv):
    cmd, rest = (argv[0], argv[1:]) if argv else ("", [])
    if cmd == "args":
        try:
            a = parse_args(rest)
        except ArgError as e:
            print(str(e), file=sys.stderr)
            return 2
        print("W=%s\nPKGS=%s" % (shlex.quote(a.worktree), shlex.quote(" ".join(a.packages))))
        return 0
    if cmd == "go-pick" and len(rest) >= 2:
        try:
            changed = _lines(rest[0])
        except OSError:
            changed = None
        picked = pick_go(rest[1:], changed)
        if "go-fast" in rest[1:] and "go" not in rest[1:] and "go" in picked:
            print("go-fast: this change needs the full go step (core, build tags or shared files changed, the change is "
                  "not known, or all packages were asked)", file=sys.stderr)
        print(" ".join(picked))
        return 0
    if cmd == "go-fast-script" and len(rest) == 1:
        try:
            changed = _lines(rest[0])
        except OSError:
            changed = []
        sys.stdout.write(go_fast_script(cap_args().go_flag, changed))
        return 0
    if cmd == "plan":
        try:
            steps = plan(parse_args(["w"] + rest).packages)
        except ArgError as e:
            print(str(e), file=sys.stderr)
            return 2
        for kind, name in steps:
            print(kind if name is None else "%s %s" % (kind, name))
        return 0
    if cmd == "testrun" and len(rest) in (2, 3):
        sha = rest[0]
        try:
            run = parse_live(_read(rest[1]))
            cpu, free = (None, None)
            if len(rest) == 3 and os.path.exists(rest[2]):
                cpu, free = parse_sampler(_read(rest[2]))
            print(format_testrun(sha, run, cpu, free))
            return 0
        except (RunIncomplete, SummaryMissing, OSError) as e:
            print(format_testrun_error(sha, str(e)))
            return 1
    if cmd == "warm-plan" and len(rest) == 5:
        sent, head, anc, cf, df = rest
        try:
            p = warm_plan(sent if valid_sha(sent) else None, head, _lines(cf), _lines(df), anc == "yes")
        except OSError as e:
            p = WarmPlan(True, [], [], "could not read the change lists: %s" % e)
        print(("full %s" % p.reason) if p.full else ("warm %d files (%s)" % (len(p.send), p.reason)))
        return 0
    if cmd == "install-needed" and len(rest) == 1:
        try:
            return 0 if install_needed(_lines(rest[0])) else 1
        except OSError:
            return 0
    if cmd == "warm-name" and len(rest) == 1:
        print(warm_name(rest[0]))
        return 0
    if cmd == "valid-sha" and len(rest) == 1:
        return 0 if valid_sha(rest[0]) else 1
    if cmd == "cap" and not rest:
        c = cap_args()
        print("NODE_CAP=%s\nGO_CAP=%s\nNICE=%s" % (shlex.quote(c.node_flag), shlex.quote(c.go_flag), shlex.quote(c.nice)))
        return 0
    if cmd == "node-shim" and len(rest) == 1:
        sys.stdout.write(node_shim(rest[0], cap_args().node_flag))
        return 0
    if cmd == "guard" and len(rest) >= 3 and rest[1] == "--":
        return guard(rest[0], rest[2:])
    if cmd == "manifest" and not rest:
        print("\n".join(manifest(sys.stdin.read().splitlines())))
        return 0
    print(__doc__.split("Library")[0].strip() + "\nusage: ryzen_test_lib.py args|go-pick|go-fast-script|plan|testrun|warm-plan|install-needed|warm-name|valid-sha|manifest|cap|node-shim|guard ...", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
