#!/usr/bin/env python3
"""Pure parts of the Ryzen test runner (scripts/ryzen-test.sh). v1.2.0 T7, R209 (Cheng 12 Dec 2026: lighter,
systematic testing). Nothing in the library reads a file or runs a command: the shell script does the ssh, tar,
scp and the package loop, and calls this for the argument check, the ordered plan and the one 'testrun' summary line.

Library (no I/O):  parse_args, plan, parse_live, overhead_seconds, parse_sampler, format_testrun,
                   format_testrun_error, parse_testrun
Command line (the only I/O, for the shell script):
  args <worktree> [package ...]      prints  W='...'  and  PKGS='...'  for the shell to eval (exit 2 on a bad call)
  plan [package ...]                 prints one step per line: prep, pkg <name> ..., teardown
  testrun <sha> <stamped-live-file> [sampler-file]
                                     prints the 'testrun' line (exit 1 and an 'error=' line when the run cannot be read)

Stamped live lines are the runner's live-log lines with the host's HH:MM:SS in front, for example
  09:44:11 [c1d2e4cd88] === PKG go           09:46:42 [c1d2e4cd88] ℹ pass 45         09:50:41 ===== 09:50:41 c1d2e4cd88 done: rc=0
The first line starts the run, the first '=== PKG' line ends the overhead, a package ends where the next one starts
(or at '=== TEARDOWN', or at the done line), the 'done: rc=' line ends the run.
"""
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
    return LiveRun(start, end, rc, sha or "", rows, teardown)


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
            out[k] = v if k == "sha" else (None if v == "na" else int(v))
        elif ":" in tok:
            n, s = tok.rsplit(":", 1)
            out["packages"].append((n, int(s)))
    return out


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
    print(__doc__.split("Library")[0].strip() + "\nusage: ryzen_test_lib.py args|plan|testrun ...", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
