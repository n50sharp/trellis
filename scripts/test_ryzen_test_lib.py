#!/usr/bin/env python3
"""Unit tests for scripts/ryzen_test_lib.py (v1.2.0 T7, R209: the test runner's plan and its one 'testrun' line).

Run:  python3 -I scripts/test_ryzen_test_lib.py   (-I: the script folder is not on sys.path, so the library is
loaded by file path below).  No network, no Ryzen: the fixtures are the captured output of run c1d2e4cd88
(12 Dec 2026, 09:43:15-09:50:41, 11 packages, 446 s) and the host sampler file of the run before it.
"""
import importlib.util
import subprocess
import sys
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
FIX = SCRIPTS / "fixtures"
spec = importlib.util.spec_from_file_location("ryzen_test_lib", SCRIPTS / "ryzen_test_lib.py")
lib = importlib.util.module_from_spec(spec)
sys.modules["ryzen_test_lib"] = lib
spec.loader.exec_module(lib)

LIVE = (FIX / "ryzen-live-c1d2e4cd88.txt").read_text(encoding="utf-8").splitlines()
SAMPLES = (FIX / "ryzen-sampler-c1d2e4cd88.txt").read_text(encoding="utf-8").splitlines()
NAMES = ["go", "skills", "memory", "fleet", "mission", "aux-node", "canvas", "agent-runtime", "tools", "pane",
         "browser-ext"]


def cli(*args):
    return subprocess.run([sys.executable, "-I", str(SCRIPTS / "ryzen_test_lib.py"), *args],
                          capture_output=True, text=True)


class ParseLive(unittest.TestCase):
    def test_every_package_of_the_captured_run_has_a_row(self):
        run = lib.parse_live(LIVE)
        self.assertEqual([p.name for p in run.packages], NAMES)

    def test_go_and_aux_node_seconds_match_the_measured_run(self):
        by = {p.name: p for p in lib.parse_live(LIVE).packages}
        self.assertAlmostEqual(by["go"].seconds, 151, delta=3)
        self.assertAlmostEqual(by["aux-node"].seconds, 81, delta=3)
        self.assertAlmostEqual(by["mission"].seconds, 70, delta=3)

    def test_pass_and_fail_counts(self):
        by = {p.name: p for p in lib.parse_live(LIVE).packages}
        self.assertEqual((by["mission"].passed, by["mission"].failed), (3170, 0))
        self.assertEqual((by["go"].passed, by["go"].failed), (45, 0))

    def test_overhead_is_56_seconds(self):
        self.assertEqual(lib.overhead_seconds(lib.parse_live(LIVE)), 56)

    def test_run_total_and_rc(self):
        run = lib.parse_live(LIVE)
        self.assertEqual(run.total_seconds, 446)
        self.assertEqual(run.rc, 0)
        self.assertEqual(run.sha, "c1d2e4cd88")

    def test_package_without_summary_line_is_an_error_never_zero_seconds(self):
        # drop the pass/fail lines of the 'mission' package only
        out, pkg = [], None
        for l in LIVE:
            if "=== PKG " in l:
                pkg = l.split("=== PKG ")[1].strip()
            if pkg == "mission" and "ℹ " in l:
                continue
            out.append(l)
        self.assertLess(len(out), len(LIVE))
        with self.assertRaises(lib.SummaryMissing) as ctx:
            lib.parse_live(out)
        self.assertIn("mission", str(ctx.exception))

    def test_run_without_end_line_is_an_error(self):
        with self.assertRaises(lib.RunIncomplete):
            lib.parse_live(LIVE[:-1])

    def test_run_without_any_package_is_an_error(self):
        with self.assertRaises(lib.RunIncomplete):
            lib.parse_live([LIVE[0], LIVE[-1]])

    def test_midnight_wrap(self):
        lines = ["23:59:50 ===== 23:59:50 Ryzen test run abc (x): go",
                 "23:59:58 [abc] === PKG go",
                 "00:00:10 [abc] ℹ pass 1", "00:00:10 [abc] ℹ fail 0",
                 "00:00:12 ===== 00:00:12 abc done: rc=0"]
        run = lib.parse_live(lines)
        self.assertEqual(run.packages[0].seconds, 14)
        self.assertEqual(lib.overhead_seconds(run), 8)
        self.assertEqual(run.total_seconds, 22)

    def test_teardown_marker_ends_the_last_package(self):
        lines = LIVE[:-1] + ["09:50:36 === TEARDOWN", LIVE[-1]]
        run = lib.parse_live(lines)
        self.assertEqual(run.packages[-1].seconds, 7)  # 09:50:29 -> 09:50:36
        self.assertEqual(run.teardown_seconds, 5)      # 09:50:36 -> 09:50:41
        self.assertEqual(run.total_seconds, 446)

    def test_fail_lines_add_up(self):
        lines = ["10:00:00 ===== 10:00:00 Ryzen test run abc (x): a",
                 "10:00:05 [abc] === PKG a", "10:00:09 [abc] ℹ pass 3", "10:00:09 [abc] ℹ fail 2",
                 "10:00:10 ===== 10:00:10 abc done: rc=1"]
        run = lib.parse_live(lines)
        self.assertEqual((run.packages[0].passed, run.packages[0].failed, run.rc), (3, 2, 1))


class Sampler(unittest.TestCase):
    def test_peak_cpu_and_min_free_of_the_measured_run(self):
        self.assertEqual(lib.parse_sampler(SAMPLES), (100, 46956))

    def test_comments_and_empty_cpu_are_skipped(self):
        self.assertEqual(lib.parse_sampler(["# start x", "10:00:00 cpu= freemb=500 trellisdMB=", "10:00:01 cpu=7 freemb=900"]),
                         (7, 500))

    def test_no_samples_means_unknown_not_zero(self):
        self.assertEqual(lib.parse_sampler(["# start only"]), (None, None))


class TestrunLine(unittest.TestCase):
    def test_line_parses_back_to_the_same_numbers(self):
        run = lib.parse_live(LIVE)
        line = lib.format_testrun("c1d2e4cd88", run, 100, 46956)
        self.assertEqual(line.count("\n"), 0)
        self.assertTrue(line.startswith("testrun "))
        back = lib.parse_testrun(line)
        self.assertEqual(back["sha"], "c1d2e4cd88")
        self.assertEqual((back["total_s"], back["overhead_s"], back["tests_s"]), (446, 56, 390))
        self.assertEqual((back["peak_cpu"], back["min_free_mb"]), (100, 46956))
        self.assertEqual(back["packages"], [(p.name, p.seconds) for p in run.packages])
        self.assertEqual(dict(back["packages"])["go"], 151)

    def test_unknown_load_is_written_na_and_read_back_as_none(self):
        line = lib.format_testrun("abc", lib.parse_live(LIVE), None, None)
        self.assertIn("peak_cpu=na", line)
        back = lib.parse_testrun(line)
        self.assertEqual((back["peak_cpu"], back["min_free_mb"]), (None, None))

    def test_live_log_prefix_is_accepted(self):
        line = "[c1d2e4cd88] " + lib.format_testrun("c1d2e4cd88", lib.parse_live(LIVE), 1, 2)
        self.assertEqual(lib.parse_testrun(line)["total_s"], 446)

    def test_failed_measurement_line_says_why(self):
        line = lib.format_testrun_error("abc", "package mission has no test summary")
        back = lib.parse_testrun(line)
        self.assertEqual(back["sha"], "abc")
        self.assertIn("mission", back["error"])


class ArgsAndPlan(unittest.TestCase):
    def test_defaults(self):
        a = lib.parse_args(["/w"])
        self.assertEqual(a.worktree, "/w")
        self.assertEqual(a.packages, ["mission", "aux-node", "tools", "browser-ext", "pane", "fleet"])

    def test_explicit_packages_keep_their_order(self):
        self.assertEqual(lib.parse_args(["/w", "go", "skills"]).packages, ["go", "skills"])

    def test_missing_worktree_is_an_error(self):
        with self.assertRaises(lib.ArgError):
            lib.parse_args([])

    def test_unsafe_package_name_is_refused(self):
        for bad in ("a;b", "$(x)", "../x", "a b", ""):
            with self.assertRaises(lib.ArgError):
                lib.parse_args(["/w", bad])

    def test_plan_is_prep_then_packages_then_teardown(self):
        self.assertEqual(lib.plan(["go", "skills"]), [("prep", None), ("pkg", "go"), ("pkg", "skills"), ("teardown", None)])

    def test_cli_args_prints_shell_assignments(self):
        r = cli("args", "/tmp/my wt", "go", "skills")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("W='/tmp/my wt'", r.stdout)
        self.assertIn("PKGS='go skills'", r.stdout)

    def test_cli_args_error_exits_2_and_prints_nothing_to_eval(self):
        r = cli("args")
        self.assertEqual(r.returncode, 2)
        self.assertEqual(r.stdout, "")

    def test_cli_plan_lists_the_steps(self):
        r = cli("plan", "go", "skills")
        self.assertEqual(r.stdout.split("\n")[:-1], ["prep", "pkg go", "pkg skills", "teardown"])

    def test_cli_testrun_end_to_end(self):
        r = cli("testrun", "c1d2e4cd88", str(FIX / "ryzen-live-c1d2e4cd88.txt"), str(FIX / "ryzen-sampler-c1d2e4cd88.txt"))
        self.assertEqual(r.returncode, 0, r.stderr)
        back = lib.parse_testrun(r.stdout.strip())
        self.assertEqual((back["total_s"], back["overhead_s"], back["peak_cpu"], back["min_free_mb"]), (446, 56, 100, 46956))

    def test_cli_testrun_without_sampler_file_still_gives_the_seconds(self):
        r = cli("testrun", "c1d2e4cd88", str(FIX / "ryzen-live-c1d2e4cd88.txt"), "/nonexistent/sampler.txt")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("peak_cpu=na", r.stdout)

    def test_cli_testrun_on_a_broken_run_prints_an_error_line_and_exits_1(self):
        r = cli("testrun", "abc", "/nonexistent/live.txt")
        self.assertEqual(r.returncode, 1)
        self.assertIn("error=", r.stdout)

SENT = "a" * 40
HEAD = "b" * 40


class WarmPlan(unittest.TestCase):
    """T10: one warm tree per branch on Ryzen; only the changed files travel when the last sent commit is an ancestor."""

    def test_ancestor_sends_changed_plus_deleted_and_is_not_full(self):
        p = lib.warm_plan(SENT, HEAD, ["core/a.go", "aux/x.ts"], ["old.txt"])
        self.assertFalse(p.full)
        self.assertEqual(p.send, ["core/a.go", "aux/x.ts", "old.txt"])
        self.assertEqual(p.deleted, ["old.txt"])

    def test_missing_sent_commit_is_full(self):
        for sent in (None, ""):
            self.assertTrue(lib.warm_plan(sent, HEAD, ["a"], []).full)

    def test_sent_that_is_not_an_ancestor_is_full(self):
        self.assertTrue(lib.warm_plan(SENT, HEAD, ["a"], [], sent_is_ancestor=False).full)

    def test_diff_that_could_not_be_made_is_full(self):
        self.assertTrue(lib.warm_plan(SENT, HEAD, None, None).full)

    def test_same_commit_sends_nothing(self):
        p = lib.warm_plan(HEAD, HEAD, [], [])
        self.assertEqual((p.full, p.send), (False, []))

    def test_a_huge_diff_is_cheaper_as_a_full_archive(self):
        many = ["f%d" % i for i in range(lib.MAX_DELTA_FILES + 1)]
        self.assertTrue(lib.warm_plan(SENT, HEAD, many, []).full)

    def test_full_plan_carries_a_reason_in_plain_words(self):
        self.assertIn("no warm tree", lib.warm_plan(None, HEAD, [], []).reason)
        self.assertIn("rebase", lib.warm_plan(SENT, HEAD, [], [], sent_is_ancestor=False).reason)


class InstallNeeded(unittest.TestCase):
    def test_false_when_no_lockfile_and_no_vendor_file_changed(self):
        self.assertFalse(lib.install_needed(["aux/packages/mission/src/a.ts", "core/main.go", "aux/package.json"]))
        self.assertFalse(lib.install_needed([]))

    def test_true_for_the_lockfile(self):
        self.assertTrue(lib.install_needed(["aux/pnpm-lock.yaml"]))

    def test_true_for_anything_under_vendor(self):
        self.assertTrue(lib.install_needed(["aux/vendor/onnx/x.node"]))

    def test_true_when_the_diff_is_unknown(self):
        self.assertTrue(lib.install_needed(None))

    def test_a_folder_that_only_starts_with_vendor_is_not_vendor(self):
        self.assertFalse(lib.install_needed(["aux/vendor-notes.md"]))


class WarmNames(unittest.TestCase):
    def test_branch_name_is_safe_for_a_folder_and_does_not_collide(self):
        a, b = lib.warm_name("sf/x/t_1"), lib.warm_name("sf_x_t_1")
        self.assertNotEqual(a, b)
        for n in (a, b, lib.warm_name("../../etc"), lib.warm_name("")):
            self.assertRegex(n, r"^[A-Za-z0-9._-]+$")
            self.assertNotIn("..", n)

    def test_detached_head_has_a_name(self):
        self.assertTrue(lib.warm_name("HEAD").startswith("detached"))

    def test_sent_commit_must_be_a_full_hash(self):
        self.assertTrue(lib.valid_sha(SENT))
        for bad in ("", "abc", "g" * 40, SENT + "; rm -rf /", None):
            self.assertFalse(lib.valid_sha(bad))


class Manifest(unittest.TestCase):
    LS = ("100644 blob " + "1" * 40 + "      12\tcore/a.go\n"
          "100755 blob " + "2" * 40 + "       5\taux/x.sh\n"
          "100644 blob " + "3" * 40 + "     900\tdocs/pic.png\n"
          "160000 commit " + "4" * 40 + "       -\tmodule\n")

    def test_lists_size_and_path_without_docs_and_without_submodules(self):
        out = lib.manifest(self.LS.splitlines())
        self.assertEqual(out, ["12\tcore/a.go", "5\taux/x.sh"])

    def test_cli_manifest_reads_stdin(self):
        r = subprocess.run([sys.executable, "-I", str(SCRIPTS / "ryzen_test_lib.py"), "manifest"],
                           input=self.LS, capture_output=True, text=True)
        self.assertEqual(r.stdout.splitlines(), ["12\tcore/a.go", "5\taux/x.sh"])


class WarmCli(unittest.TestCase):
    def run_cli(self, tmp, sent, ancestor, changed, deleted):
        c, d = Path(tmp) / "c.txt", Path(tmp) / "d.txt"
        c.write_text("\n".join(changed) + "\n" if changed else "")
        d.write_text("\n".join(deleted) + "\n" if deleted else "")
        return cli("warm-plan", sent, HEAD, ancestor, str(c), str(d))

    def test_warm_line_for_an_ancestor(self):
        import tempfile
        with tempfile.TemporaryDirectory() as t:
            r = self.run_cli(t, SENT, "yes", ["a.go"], ["b.go"])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(r.stdout.startswith("warm "), r.stdout)

    def test_full_line_when_not_an_ancestor(self):
        import tempfile
        with tempfile.TemporaryDirectory() as t:
            r = self.run_cli(t, SENT, "no", ["a.go"], [])
        self.assertTrue(r.stdout.startswith("full "), r.stdout)

    def test_full_line_when_nothing_was_sent_before(self):
        import tempfile
        with tempfile.TemporaryDirectory() as t:
            r = self.run_cli(t, "-", "no", [], [])
        self.assertTrue(r.stdout.startswith("full "), r.stdout)

    def test_install_cli_exit_code(self):
        import tempfile
        with tempfile.TemporaryDirectory() as t:
            f = Path(t) / "f.txt"
            f.write_text("core/a.go\n")
            self.assertEqual(cli("install-needed", str(f)).returncode, 1)
            f.write_text("aux/pnpm-lock.yaml\n")
            self.assertEqual(cli("install-needed", str(f)).returncode, 0)


class SentColumns(unittest.TestCase):
    """The testrun line also carries the bytes sent and the way they were sent (target: overhead <= 10 s warm)."""

    def stamped(self, sent_lines):
        return (["09:00:00 ===== 09:00:00 Ryzen test run c1 (w): skills"] + sent_lines +
                ["09:00:05 [c1] === PKG skills", "09:00:09 [c1] ℹ pass 3", "09:00:09 [c1] ℹ fail 0",
                 "09:00:09 ===== 09:00:09 c1 done: rc=0"])

    def test_sent_kb_and_mode_are_on_the_line(self):
        run = lib.parse_live(self.stamped(["09:00:02 [c1] === SENT 54000 full"]))
        line = lib.format_testrun("c1", run, None, None)
        self.assertIn("sent_kb=54000 mode=full", line)
        back = lib.parse_testrun(line)
        self.assertEqual((back["sent_kb"], back["mode"], back["overhead_s"]), (54000, "full", 5))

    def test_a_retry_adds_up_the_bytes_and_keeps_the_last_mode(self):
        run = lib.parse_live(self.stamped(["09:00:01 [c1] === SENT 12 warm", "09:00:03 [c1] === SENT 54000 full"]))
        self.assertEqual((run.sent_kb, run.mode), (54012, "full"))

    def test_old_runs_without_a_sent_line_print_as_before(self):
        run = lib.parse_live(self.stamped([]))
        self.assertNotIn("sent_kb", lib.format_testrun("c1", run, None, None))


class RunnerWarmWiring(unittest.TestCase):
    def test_runner_keeps_the_warm_tree_and_skips_install_by_the_library(self):
        text = (SCRIPTS / "ryzen-test.sh").read_text(encoding="utf-8")
        for needle in ("kheira-ci/warm", ".sent-commit", "warm-plan", "install-needed", "git archive", "flock -n",
                       "SENT", "comm -3"):
            self.assertIn(needle, text)
        # the warm tree is removed only in the private (cold) case, never at the end of a warm run
        self.assertIn("[ \\$MODE = cold ] && rm -rf \\$R", text)
        self.assertNotIn("rm -rf \\$R; find", text)


class Scripts(unittest.TestCase):
    def test_runner_is_valid_bash_and_uses_the_library(self):
        sh = SCRIPTS / "ryzen-test.sh"
        self.assertEqual(subprocess.run(["bash", "-n", str(sh)], capture_output=True, text=True).returncode, 0)
        text = sh.read_text(encoding="utf-8")
        self.assertIn("ryzen_test_lib.py", text)
        self.assertIn("stallguard.sh", text)

    def test_sampler_has_a_stop_file_and_a_time_cap(self):
        ps = (SCRIPTS / "test_load_sampler.ps1").read_text(encoding="utf-8")
        self.assertIn("sampler-$Id.stop", ps)
        self.assertIn("MaxSeconds", ps)
        self.assertIn("freemb=", ps)


if __name__ == "__main__":
    unittest.main()
