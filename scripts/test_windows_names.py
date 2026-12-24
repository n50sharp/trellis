#!/usr/bin/env python3
"""Every tracked path must be a legal name on Windows (docs/v1.5.0/README.md, card ax1).

Git on Windows refuses to check out a tree with a path Windows cannot hold: until v1.5.0 the top folder `aux/` stopped it
with "invalid path 'aux/package.json'". Rules: reserved device names with or without an ending, forbidden characters, a dot
or space at the end of a name, two names in one folder that differ only in case. scripts/ci.sh runs this file by its name.
Run alone: python3 -I scripts/test_windows_names.py"""
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# The part before the first dot counts, spaces at its end do not: `aux`, `AUX.txt`, `aux .tar.gz` all open the device.
RESERVED = re.compile(r"(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)", re.IGNORECASE)
FORBIDDEN = re.compile(r'[<>:"\\|?*\x00-\x1f]')


def tracked_paths(root):
    out = subprocess.run(["git", "ls-files", "-z"], cwd=root, check=True, capture_output=True).stdout
    return [p for p in out.decode("utf-8", "surrogateescape").split("\0") if p]


def name_problem(name):
    """Why Windows refuses this one file or folder name, or None."""
    if RESERVED.fullmatch(name.split(".", 1)[0].rstrip(" ")):
        return "reserved name"
    if FORBIDDEN.search(name):
        return "forbidden character"
    if name[-1] in ". ":
        return "ends with a dot or a space"
    return None


def same_on_windows(name):
    """Windows compares names letter by letter in upper case (so 'ß' is not 'SS')."""
    return "".join(u if len(u := c.upper()) == 1 else c for c in name)


def windows_problems(paths):
    """One line per bad file or folder (a bad folder is named once, with the number of tracked paths in it)."""
    count, reason, spelling = {}, {}, {}
    for path in paths:
        parts = path.split("/")
        for i, name in enumerate(parts, 1):
            node = "/".join(parts[:i])
            count[node] = count.get(node, 0) + 1
            if count[node] > 1:
                continue
            first = spelling.setdefault(same_on_windows(node), node)
            why = name_problem(name)
            # the parent is compared too, so only the level where the case differs is reported
            if not why and first != node and first.rpartition("/")[0] == node.rpartition("/")[0]:
                why = f"differs only in case from {first!r}"
            if why:
                reason[node] = why
    return [f"{node!r}: {why} ({count[node]} tracked)" for node, why in sorted(reason.items())]


class RuleTests(unittest.TestCase):
    def bad(self, *paths):
        return windows_problems(paths)

    def test_reserved_names_with_and_without_an_ending(self):
        for p in ("aux/a.ts", "x/CON", "x/nul.txt", "Prn.tar.gz", "com1", "LPT9.log", "com¹", "conin$", "x/aux .txt"):
            with self.subTest(p):
                self.assertEqual(len(self.bad(p)), 1)
                self.assertIn("reserved name", self.bad(p)[0])

    def test_names_that_only_contain_a_reserved_word_are_fine(self):
        self.assertEqual(self.bad("auxiliary/a.ts", "aux-node/b", "schema/aux-api.json", "doctor_aux.go", "x.aux", "com10",
                                  "console.ts", ".aux", "auxconf/x"), [])

    def test_forbidden_characters(self):
        for c in '<>:"\\|?*\t\x01':
            with self.subTest(c):
                self.assertIn("forbidden character", self.bad(f"docs/a{c}b.md")[0])

    def test_dot_or_space_at_the_end_of_a_file_or_folder(self):
        for p in ("docs/a.", "docs/a ", "docs./a", "docs /a"):
            with self.subTest(p):
                self.assertIn("ends with a dot or a space", self.bad(p)[0])
        self.assertEqual(self.bad(".gitignore", "docs/a b.md", " a"), [])

    def test_two_names_that_differ_only_in_case(self):
        self.assertEqual(self.bad("docs/Readme.md", "docs/readme.md"),
                         ["'docs/readme.md': differs only in case from 'docs/Readme.md' (1 tracked)"])
        # a folder counts too, and is named once, not again for every file in it
        self.assertEqual(self.bad("Docs/a.md", "docs/a.md", "docs/b.md"),
                         ["'docs': differs only in case from 'Docs' (2 tracked)"])
        self.assertEqual(self.bad("a/readme.md", "b/README.md", "straße", "strasse"), [])

    def test_a_bad_folder_is_named_once_with_its_size(self):
        self.assertEqual(self.bad("aux/a", "aux/b/c", "core/d"), ["'aux': reserved name (2 tracked)"])


class TrackedPathsTest(unittest.TestCase):
    def test_every_tracked_path_is_legal_on_windows(self):
        paths = tracked_paths(ROOT)
        self.assertGreater(len(paths), 1000, "git ls-files gave too few paths: this is not the repo")
        problems = windows_problems(paths)
        self.assertEqual(problems, [], "Windows cannot check out these paths:\n" + "\n".join(problems))


if __name__ == "__main__":
    unittest.main()
