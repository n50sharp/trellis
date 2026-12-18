#!/usr/bin/env python3
"""Gate v1.3.2 jv4 (owner order, Cheng 17 Dec): no JEV text or call is left in the repo.

JEV (the outside quick-decision service) was removed in v1.3.2. This test fails when any tracked file
has a name or a line that matches a forbidden word, unless scripts/no_jev_allow.txt lists it with a reason.

Forbidden words (case does not matter): the service name, the removed ledger kind, the removed HTTP route, the
removed state files and the removed egress profile marker. See FORBIDDEN below.

It runs in the merge/release checks with no extra wiring: scripts/ci.sh runs
`python3 -m unittest discover -s scripts -p "test_*.py"`. Stand-alone: `python3 -I scripts/test_no_jev.py`.

Allowlist format, one entry per line, `#` starts a comment:
    <path glob> | <regex or *> | <reason>
`*` as the second field lets the whole file through. A regex lets through only the text it matches: the line is
checked again with that text cut out, so any other forbidden word on the same line still fails. A stale entry
(it matches nothing any more) and an entry without a reason fail too, so the list cannot rot.
"""

import fnmatch
import os
import re
import subprocess
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ALLOW_FILE = os.path.join(ROOT, "scripts", "no_jev_allow.txt")

FORBIDDEN = r"jev|fast[_-]decision|/mission/api/fast|fast-shadow|fast_today|typesafe-system-one"
FORBIDDEN_RE = re.compile(FORBIDDEN, re.IGNORECASE)


def git(*args):
    out = subprocess.run(["git", "-C", ROOT, *args], capture_output=True, check=False)
    if out.returncode not in (0, 1):  # 1 = git grep found nothing
        raise RuntimeError("git %s failed: %s" % (" ".join(args), out.stderr.decode(errors="replace")))
    return out.stdout


def load_allowlist():
    entries = []
    with open(ALLOW_FILE, encoding="utf-8") as fh:
        for n, raw in enumerate(fh, 1):
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            parts = [p.strip() for p in line.split(" | ", 2)]
            entries.append({"line": n, "glob": parts[0], "rx": parts[1] if len(parts) > 1 else "",
                            "reason": parts[2] if len(parts) > 2 else ""})
    return entries


def tracked_names():
    return [p for p in git("ls-files", "-z").decode("utf-8", "replace").split("\0") if p]


def text_hits():
    """(path, line number, line text) for every forbidden word in a tracked text file."""
    hits = []
    out = git("grep", "-I", "-n", "-i", "-z", "-E", FORBIDDEN, "--", ".")
    for rec in out.split(b"\n"):
        if not rec:
            continue
        path, num, text = rec.split(b"\0", 2)
        hits.append((path.decode("utf-8", "replace"), int(num), text.decode("utf-8", "replace")))
    return hits


def binary_hits():
    """Tracked binary files (images, archives) whose bytes contain a forbidden word."""
    every = git("grep", "-l", "-i", "-z", "-E", FORBIDDEN, "--", ".").decode("utf-8", "replace").split("\0")
    text = git("grep", "-I", "-l", "-i", "-z", "-E", FORBIDDEN, "--", ".").decode("utf-8", "replace").split("\0")
    return sorted(set(p for p in every if p) - set(p for p in text if p))


def file_entries(entries, path):
    return [e for e in entries if fnmatch.fnmatchcase(path, e["glob"])]


def violations(entries):
    """Every forbidden word the allowlist does not cover, as readable strings."""
    bad = []
    for name in tracked_names():
        if FORBIDDEN_RE.search(name) and not any(e["rx"] == "*" for e in file_entries(entries, name)):
            bad.append("file name: %s" % name)
    for path, num, text in text_hits():
        es = file_entries(entries, path)
        if any(e["rx"] == "*" for e in es):
            continue
        rest = text
        for e in es:
            rest = re.sub(e["rx"], "", rest)
        if FORBIDDEN_RE.search(rest):
            bad.append("%s:%d: %s" % (path, num, text.strip()[:160]))
    for path in binary_hits():
        if not any(e["rx"] == "*" for e in file_entries(entries, path)):
            bad.append("binary file: %s" % path)
    return bad


class NoJev(unittest.TestCase):
    def test_no_jev_text_or_call_outside_the_allowlist(self):
        bad = violations(load_allowlist())
        self.assertEqual(bad, [], "JEV text left outside scripts/no_jev_allow.txt (%d):\n  %s"
                         % (len(bad), "\n  ".join(bad[:40])))

    def test_the_fast_decisions_doc_is_gone(self):
        self.assertFalse(os.path.exists(os.path.join(ROOT, "docs", "fast-decisions.md")))

    def test_every_allowlist_entry_has_a_reason_and_is_still_needed(self):
        entries = load_allowlist()
        self.assertTrue(entries, "allowlist is empty")
        names = tracked_names()
        hit_paths = {}
        for path, _num, text in text_hits():
            hit_paths.setdefault(path, []).append(text)
        for path in binary_hits():
            hit_paths.setdefault(path, []).append("")
        for e in entries:
            where = "no_jev_allow.txt:%d (%s)" % (e["line"], e["glob"])
            self.assertTrue(e["reason"], "%s has no reason" % where)
            matched = [p for p in names if fnmatch.fnmatchcase(p, e["glob"])]
            self.assertTrue(matched, "%s matches no tracked file: remove it" % where)
            if e["rx"] == "*":
                live = any(p in hit_paths or FORBIDDEN_RE.search(p) for p in matched)
            else:
                rx = re.compile(e["rx"])
                live = any(rx.search(t) for p in matched for t in hit_paths.get(p, []))
            self.assertTrue(live, "%s allows text that is not there any more: remove it" % where)


if __name__ == "__main__":
    unittest.main()
