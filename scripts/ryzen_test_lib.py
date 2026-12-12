#!/usr/bin/env python3
"""Pure parts of the Ryzen test runner (scripts/ryzen-test.sh). v1.2.0 T7, R209 (Cheng 12 Dec 2026: lighter,
systematic testing). Nothing in the library reads a file or runs a command: the shell script does the ssh, tar,
scp and the package loop, and calls this for the argument check, the ordered plan and the one 'testrun' summary line.

Library (no I/O):  parse_args, plan, parse_live, overhead_seconds, parse_sampler, format_testrun,
                   format_testrun_error, parse_testrun,
                   warm_plan, install_needed, warm_name, valid_sha, manifest        (v1.2.0 T10, warm tree)
Command line (the only I/O, for the shell script):
  args <worktree> [package ...]      prints  W='...'  and  PKGS='...'  for the shell to eval (exit 2 on a bad call)
  plan [package ...]                 prints one step per line: prep, pkg <name> ..., teardown
  testrun <sha> <stamped-live-file> [sampler-file]
                                     prints the 'testrun' line (exit 1 and an 'error=' line when the run cannot be read)
  warm-plan <sent|-> <head> <yes|no> <changed-file> <deleted-file>
                                     prints 'warm <n> files' or 'full <reason>' (is the last sent commit an ancestor: yes|no)
  install-needed <changed-file>      exit 0 when pnpm install must run (lockfile or vendor changed), exit 1 when not
  warm-name <branch>                 prints the folder name of the branch's warm tree under ~/kheira-ci/warm/
  valid-sha <text>                   exit 0 when the text is a full 40-character commit hash
  manifest                           reads 'git ls-tree -r -l HEAD' on stdin, prints 'size<TAB>path' per file (no docs/)

Warm tree (T10, R209): Ryzen keeps ~/kheira-ci/warm/<branch>/ with a .sent-commit file. When that commit is an ancestor
of the commit under test, only `git diff --name-only <sent>..HEAD` (and the deleted paths) travel; the lockfile and
aux/vendor decide whether `pnpm install` runs again. Stamped live lines also carry '=== SENT <kb> <full|warm|cold>'.

Stamped live lines are the runner's live-log lines with the host's HH:MM:SS in front, for example
  09:44:11 [c1d2e4cd88] === PKG go           09:46:42 [c1d2e4cd88] ℹ pass 45         09:50:41 ===== 09:50:41 c1d2e4cd88 done: rc=0
The first line starts the run, the first '=== PKG' line ends the overhead, a package ends where the next one starts
(or at '=== TEARDOWN', or at the done line), the 'done: rc=' line ends the run.
"""
import hashlib
import os
import re
import shlex
import sys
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
    return LiveRun(start, end, rc, sha or "", rows, teardown, sent_kb, mode)


def overhead_seconds(run):
    """Seconds from the start of the run (pack, copy, unpack, install) to the first package."""
    if not run.packages:
        raise RunIncomplete("no package, so no overhead")
    return run.packages[0].start - run.start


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
    """pnpm install runs again only when the lockfile or aux/vendor changed (a warm tree's store is resolved for its
    lockfile). None = the diff is unknown: install."""
    if changed_files is None:
        return True
    return any(f == "aux/pnpm-lock.yaml" or f == "aux/vendor" or f.startswith("aux/vendor/") for f in changed_files)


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
    if cmd == "manifest" and not rest:
        print("\n".join(manifest(sys.stdin.read().splitlines())))
        return 0
    print(__doc__.split("Library")[0].strip() + "\nusage: ryzen_test_lib.py args|plan|testrun|warm-plan|install-needed|warm-name|valid-sha|manifest ...", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
