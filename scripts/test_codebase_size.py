#!/usr/bin/env python3
"""Unit tests for scripts/codebase_size.py (v1.2.0 H8: size ceilings, R207 'Track the size').

Run: python3 -I scripts/test_codebase_size.py
"""
import importlib.util
import json
import os
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "codebase_size.py")

spec = importlib.util.spec_from_file_location("codebase_size", SCRIPT)
cs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cs)

HEADER = ("| Version | Date | Commit | Files | Product code lines | Test lines | UI lines (html/css) | Docs lines | "
          "Other lines | Plan lines | Total lines | Repo MB | Release MB |")


def put(path, text):
    with open(path, "w") as f:
        f.write(text)


def get(path):
    with open(path) as f:
        return f.read()


def size_row(ver, code, test, total, mb):
    return f"| {ver} | 2026-12-12 | abcdef01 | 10 | {code:,} | {test:,} | 0 | 0 | 0 | 0 | {total:,} | 1.0 | {mb} |"


def size_file(*rows):
    return "# sizes\n\n" + HEADER + "\n|" + "---|" * 13 + "\n" + "\n".join(rows) + "\n"


BUDGET = {"product_lines": 1000, "test_lines": 2000, "total_lines": 5000, "release_mb": 1100.0}


class Env:
    def __init__(self, test, rows, changelog="| R1 | x |\n", budget=None):
        self.tmp = tempfile.TemporaryDirectory()
        test.addCleanup(self.tmp.cleanup)
        self.size = os.path.join(self.tmp.name, "size.md")
        self.budget = os.path.join(self.tmp.name, "budget.json")
        self.changelog = os.path.join(self.tmp.name, "CHANGELOG.md")
        put(self.size, size_file(*rows))
        put(self.budget, json.dumps(budget or BUDGET))
        put(self.changelog, changelog)

    def args(self, *extra):
        return [*extra, "--size-file", self.size, "--budget", self.budget, "--changelog", self.changelog]

    def run_cli(self, *extra):
        return subprocess.run(["python3", "-I", SCRIPT, *self.args(*extra)], capture_output=True, text=True)


class CheckTests(unittest.TestCase):
    def test_over_budget_without_reason_exits_1_naming_the_column(self):
        e = Env(self, [size_row("1.2.1", 900, 2500, 4000, "1000.0")])
        r = e.run_cli("--check")
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        out = r.stdout + r.stderr
        self.assertIn("Test lines", out)
        self.assertIn("1.2.1", out)
        self.assertNotIn("Product code lines", out)

    def test_every_over_column_is_named(self):
        e = Env(self, [size_row("1.2.1", 1500, 2500, 6000, "1200.0")])
        r = e.run_cli("--check")
        self.assertEqual(r.returncode, 1)
        for col in ("Product code lines", "Test lines", "Total lines", "Release MB"):
            self.assertIn(col, r.stdout + r.stderr)

    def test_over_budget_with_size_reason_row_exits_0(self):
        log = "| R1 | x |\n| size | 1.2.1 | tests grew 500 lines: new coverage for the planner | owner OK |\n"
        e = Env(self, [size_row("1.2.1", 900, 2500, 4000, "1000.0")], changelog=log)
        r = e.run_cli("--check")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_reason_for_another_version_does_not_count(self):
        log = "| size | 1.2.0 | old reason |\n| size | 1.2.10 | prefix must not match |\n"
        e = Env(self, [size_row("1.2.1", 900, 2500, 4000, "1000.0")], changelog=log)
        self.assertEqual(e.run_cli("--check").returncode, 1)

    def test_under_budget_exits_0(self):
        e = Env(self, [size_row("1.2.1", 900, 1900, 4000, "1000.0")])
        self.assertEqual(e.run_cli("--check").returncode, 0)

    def test_dash_release_mb_is_skipped(self):
        e = Env(self, [size_row("1.2.1", 900, 1900, 4000, "-")])
        self.assertEqual(e.run_cli("--check").returncode, 0)

    def test_checks_latest_row_by_default_and_a_named_version_on_request(self):
        e = Env(self, [size_row("1.2.0", 900, 2500, 4000, "1000.0"), size_row("1.2.1", 900, 1900, 4000, "1000.0")])
        self.assertEqual(e.run_cli("--check").returncode, 0)
        self.assertEqual(e.run_cli("--check", "1.2.0").returncode, 1)

    def test_unknown_version_exits_1(self):
        e = Env(self, [size_row("1.2.1", 900, 1900, 4000, "1000.0")])
        self.assertEqual(e.run_cli("--check", "9.9.9").returncode, 1)

    def test_shipped_budget_file_has_the_four_ceilings(self):
        b = json.loads(get(os.path.join(HERE, "codebase_size_budget.json")))
        for k in ("product_lines", "test_lines", "total_lines", "release_mb"):
            self.assertGreater(b[k], 0, k)
        self.assertTrue(b.get("_reason"))

    def test_shipped_budget_passes_the_1_1_2_row_it_was_set_from(self):
        b = json.loads(get(os.path.join(HERE, "codebase_size_budget.json")))
        self.assertGreaterEqual(b["product_lines"], 261995)
        self.assertGreaterEqual(b["test_lines"], 276701)
        self.assertGreaterEqual(b["total_lines"], 634858)
        self.assertGreaterEqual(b["release_mb"], 1066.1)

    def test_old_12_column_rows_are_still_read(self):
        old_header = ("| Version | Date | Commit | Files | Product code lines | Test lines | UI lines (html/css) | Docs lines | "
                      "Other lines | Total lines | Repo MB | Release MB |")
        e = Env(self, [], budget={"product_lines": 300000, "test_lines": 300000, "total_lines": 700000,
                                  "release_mb": 1100})
        put(e.size, "# s\n\n" + old_header + "\n|" + "---|" * 12 +
                                "\n| 1.1.2 | 2026-12-12 | c8cacfc3 | 3,781 | 261,995 | 276,701 | 19,822 | 32,939 | 43,401 | 634,858 | 29.8 | 1066.1 |\n")
        self.assertEqual(e.run_cli("--check").returncode, 0)


def git(repo, *a):
    subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True, capture_output=True)


class PlanLinesTests(unittest.TestCase):
    def make_repo(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        repo = tmp.name
        files = {
            "scripts/v120_cards.py": "a\nb\nc\n",         # plan, 3
            "scripts/v0112_r89_card.py": "a\nb\n",        # plan, 2
            "scripts/codebase_size.py": "a\nb\nc\nd\n",   # product, 4
            "scripts/test_codebase_size.py": "a\n",       # test, 1
            "core/x.go": "a\nb\n",                        # product, 2
            "other/not_cards.py": "a\n",                  # product, 1 (not under scripts/)
            "other/scripts/v1_cards.py": "a\n",           # product, 1 (only top-level scripts/ counts)
        }
        git(repo, "init", "-q")
        for p, body in files.items():
            os.makedirs(os.path.dirname(os.path.join(repo, p)), exist_ok=True)
            put(os.path.join(repo, p), body)
        git(repo, "add", "-A")
        git(repo, "commit", "-q", "-m", "x")
        return repo

    def test_card_scripts_are_plan_lines_not_product_code(self):
        repo = self.make_repo()
        old = cs.REPO
        cs.REPO = repo
        try:
            _, _, _, _, c = cs.measure("HEAD")
        finally:
            cs.REPO = old
        self.assertEqual(c["plan"], 5)
        self.assertEqual(c["code"], 4 + 2 + 1 + 1)
        self.assertEqual(c["test"], 1)

    def test_total_includes_plan_and_row_has_plan_column(self):
        repo = self.make_repo()
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "size.md")
            old = (cs.REPO, cs.OUT)
            cs.REPO, cs.OUT = repo, out
            try:
                row = cs.write_row("1.2.1", "HEAD")
            finally:
                cs.REPO, cs.OUT = old
            text = get(out)
            self.assertIn("Plan lines", text)
            cells = [x.strip() for x in row.strip("|").split("|")]
            hdr = [x.strip() for x in HEADER.strip("|").split("|")]
            self.assertEqual(len(cells), len(hdr))
            self.assertEqual(cells[hdr.index("Plan lines")], "5")
            self.assertEqual(cells[hdr.index("Total lines")], "14")

    def test_write_row_upgrades_old_12_column_file(self):
        repo = self.make_repo()
        old_header = ("| Version | Date | Commit | Files | Product code lines | Test lines | UI lines (html/css) | Docs lines | "
                      "Other lines | Total lines | Repo MB | Release MB |")
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "size.md")
            put(out, "# s\n\n" + old_header + "\n|" + "---|" * 12 +
                                  "\n| 1.1.2 | 2026-12-12 | c8cacfc3 | 3,781 | 261,995 | 276,701 | 19,822 | 32,939 | 43,401 | 634,858 | 29.8 | 1066.1 |\n")
            old = (cs.REPO, cs.OUT)
            cs.REPO, cs.OUT = repo, out
            try:
                cs.write_row("1.2.1", "HEAD")
            finally:
                cs.REPO, cs.OUT = old
            lines = [l for l in get(out).splitlines() if l.startswith("|")]
            counts = {l.count("|") for l in lines}
            self.assertEqual(len(counts), 1, lines)
            self.assertIn("261,995", get(out))


class WriteRowFailsTheChainTests(unittest.TestCase):
    def test_write_row_exits_1_when_new_row_is_over_ceiling_without_reason(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        repo = os.path.join(tmp.name, "r")
        os.makedirs(os.path.join(repo, "scripts"))
        git(repo, "init", "-q")
        put(os.path.join(repo, "scripts", "a.py"), "x\n" * 50)
        git(repo, "add", "-A")
        git(repo, "commit", "-q", "-m", "x")
        budget = os.path.join(tmp.name, "b.json")
        put(budget, json.dumps({"product_lines": 10, "test_lines": 10, "total_lines": 10, "release_mb": 10}))
        log = os.path.join(tmp.name, "CHANGELOG.md")
        put(log, "| R1 | x |\n")
        out = os.path.join(tmp.name, "size.md")
        base = ["python3", "-I", SCRIPT, "1.2.1", "HEAD", "--repo", repo, "--size-file", out, "--budget", budget,
                "--changelog", log]
        r = subprocess.run(base, capture_output=True, text=True)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("Product code lines", r.stdout + r.stderr)
        self.assertIn("| 1.2.1 |", get(out))  # the row is still recorded
        put(log, "| size | 1.2.1 | this version adds a scanner | ok |\n")
        r = subprocess.run(base, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
