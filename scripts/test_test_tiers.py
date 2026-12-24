#!/usr/bin/env python3
"""Unit tests for scripts/test_tiers.py (v1.2.0 T8, R209: a card's accept and the merge check run owned +
dependent packages only). Run: python3 -I scripts/test_test_tiers.py"""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
TIERS_SCRIPT = SCRIPTS_DIR / "test_tiers.py"

sys.path.insert(0, str(SCRIPTS_DIR))
import test_tiers  # noqa: E402

MAP = test_tiers.load_map()
ALL = set(test_tiers.all_names(MAP))

# the 15 workspace packages the release has to cover (04-testing.md E7: cli, context, scheduler and checkpoints
# were never run by the old fixed list) plus the core lane
PACKAGES_15 = {
    "agent-runtime", "aux-node", "aux-sdk", "browser-ext", "canvas", "checkpoints", "cli", "context",
    "fleet", "memory", "mission", "pane", "scheduler", "skills", "tools",
}


def run_cli(*args, cwd=REPO_ROOT):
    return subprocess.run([sys.executable, "-I", str(TIERS_SCRIPT), *args], cwd=cwd,
                          capture_output=True, text=True)


class MapCoversEverything(unittest.TestCase):
    def test_all_15_packages_and_the_core_lane_are_in_the_map(self):
        self.assertEqual(ALL, PACKAGES_15 | {"go"})

    def test_every_package_names_its_own_dir(self):
        for name in PACKAGES_15:
            self.assertIn(f"auxiliary/packages/{name}/", MAP["packages"][name]["dirs"], name)


class AffectedSet(unittest.TestCase):
    def test_aux_node_only_change_maps_to_aux_node_and_its_dependents_never_mission_or_go(self):
        got = set(test_tiers.affected(["auxiliary/packages/aux-node/src/index.ts"], MAP))
        self.assertIn("aux-node", got)
        # nobody depends on aux-node today: the set is exactly itself
        self.assertEqual(got, {"aux-node"} | test_tiers.dependents_of(MAP, "aux-node"))
        self.assertNotIn("mission", got)
        self.assertNotIn("go", got)

    def test_aux_sdk_change_maps_to_every_package_that_depends_on_it(self):
        got = set(test_tiers.affected(["auxiliary/packages/aux-sdk/src/atomic_file.ts"], MAP))
        direct = {n for n, p in MAP["packages"].items() if "aux-sdk" in p["deps"]}
        self.assertTrue(direct)  # the map must actually record that others depend on aux-sdk
        self.assertTrue(direct <= got)
        self.assertIn("aux-sdk", got)
        self.assertNotIn("go", got)
        # transitive: fleet -> mission, tools -> skills -> aux-node, agent-runtime
        self.assertTrue({"mission", "skills", "aux-node", "agent-runtime"} <= got)

    def test_transitive_dependents_follow_the_chain(self):
        got = set(test_tiers.affected(["auxiliary/packages/tools/src/x.ts"], MAP))
        self.assertTrue({"tools", "skills", "agent-runtime", "aux-node"} <= got)  # tools -> skills -> aux-node
        self.assertNotIn("mission", got)

    def test_a_leaf_change_stays_a_leaf(self):
        self.assertEqual(set(test_tiers.affected(["auxiliary/packages/pane/src/a.ts"], MAP)), {"pane"})
        self.assertEqual(set(test_tiers.affected(["auxiliary/packages/mission/static/app.js"], MAP)), {"mission"})

    def test_unknown_path_maps_to_every_package(self):
        for p in ("brand-new-dir/file.txt", "auxiliary/package.json", "auxiliary/pnpm-lock.yaml", "scripts/ci.sh", ""):
            self.assertEqual(set(test_tiers.affected([p], MAP)), ALL, p)

    def test_one_unknown_path_among_known_ones_still_runs_everything(self):
        self.assertEqual(set(test_tiers.affected(["auxiliary/packages/pane/src/a.ts", "mystery.bin"], MAP)), ALL)

    def test_a_prefix_lookalike_dir_is_not_the_package(self):
        # auxiliary/packages/memory-extra/ is not auxiliary/packages/memory/
        self.assertEqual(set(test_tiers.affected(["auxiliary/packages/memory-extra/a.ts"], MAP)), ALL)

    def test_core_change_maps_to_go_only(self):
        self.assertEqual(set(test_tiers.affected(["core/internal/api/x.go"], MAP)), {"go"})

    def test_shared_lane_maps_to_everything(self):
        for p in ("auxiliary/contracts/foo.json", "schema/v1/core-api.json", "policy/golden/a.json"):
            self.assertEqual(set(test_tiers.affected([p], MAP)), ALL, p)

    def test_non_code_lane_runs_nothing(self):
        self.assertEqual(test_tiers.affected([".trail/learnings/x.md"], MAP), [])

    def test_only_card_plan_scripts_run_nothing_every_other_script_runs_everything(self):
        # scripts/v*_cards.py are kanban plan files nothing reads. Every other script is code that decides or
        # runs the tests (the map, the helper, the runner library, ci.sh ...) and no gate runs its own test_*.py,
        # so it runs EVERY package: a stale map must never under-test the merges after it.
        self.assertEqual(test_tiers.affected(["scripts/v120_cards.py", "scripts/v99_cards.py"], MAP), [])
        for p in ("scripts/test_tiers.py", "scripts/test_test_tiers.py", "scripts/test_tiers.json",
                  "scripts/ryzen_test_lib.py", "scripts/test_ryzen_test_lib.py", "scripts/api_compat.py",
                  "scripts/release.sh", "scripts/sub/deeper.py"):
            self.assertEqual(set(test_tiers.affected([p], MAP)), ALL, p)

    def test_the_tiers_doc_runs_nothing_but_the_specs_run_everything(self):
        self.assertEqual(test_tiers.affected(["docs/test-tiers.md"], MAP), [])
        self.assertEqual(set(test_tiers.affected(["docs/spec/05-design.md"], MAP)), ALL)  # tests read the specs

    def test_non_code_path_next_to_a_package_path_does_not_widen(self):
        self.assertEqual(set(test_tiers.affected([".trail/learnings/x.md", "auxiliary/packages/pane/a.ts"], MAP)),
                         {"pane"})

    def test_no_paths_means_no_packages(self):
        self.assertEqual(test_tiers.affected([], MAP), [])

    def test_extra_packages_add_their_dependents_on_top(self):
        got = set(test_tiers.affected([], MAP, extra=["tools"]))
        self.assertTrue({"tools", "skills", "agent-runtime", "aux-node"} <= got)

    def test_extra_unknown_package_name_is_an_error(self):
        with self.assertRaises(ValueError):
            test_tiers.affected([], MAP, extra=["nope"])

    def test_output_order_is_stable_and_without_duplicates(self):
        got = test_tiers.affected(["auxiliary/packages/aux-sdk/src/a.ts", "auxiliary/packages/aux-sdk/src/b.ts"], MAP)
        self.assertEqual(got, sorted(set(got)))


class CheckAgainstPackageJson(unittest.TestCase):
    def make_repo(self, root, pkgs):
        """pkgs: {dirname: {"name":..., "dependencies": {...}}} under root/auxiliary/packages/."""
        for d, pj in pkgs.items():
            p = Path(root) / "auxiliary" / "packages" / d
            (p / "src").mkdir(parents=True)
            (p / "package.json").write_text(json.dumps(pj))
        (Path(root) / "auxiliary" / "pnpm-workspace.yaml").write_text('packages:\n  - "packages/*"\n')

    def tiny_map(self, deps_b):
        return {
            "packages": {
                "a": {"dirs": ["auxiliary/packages/a/"], "deps": []},
                "b": {"dirs": ["auxiliary/packages/b/"], "deps": deps_b},
            },
            "core": {"name": "go", "dirs": ["core/"]},
            "shared": {"dirs": ["schema/"]},
            "ignore": [],
        }

    def write(self, td, m):
        mp = Path(td) / "map.json"
        mp.write_text(json.dumps(m))
        return mp

    def test_real_repo_map_matches_the_real_package_json_files(self):
        r = run_cli("--check")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_a_package_json_dependency_missing_from_the_map_exits_2(self):
        with tempfile.TemporaryDirectory() as td:
            self.make_repo(td, {
                "a": {"name": "@trellis/a"},
                "b": {"name": "@trellis/b", "dependencies": {"@trellis/a": "workspace:*"}},
            })
            mp = self.write(td, self.tiny_map(deps_b=[]))  # the map forgot b -> a
            r = run_cli("--check", "--map", str(mp), "--root", td)
            self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
            self.assertIn("b", r.stdout + r.stderr)
            self.assertIn("a", r.stdout + r.stderr)

    def test_a_dev_dependency_missing_from_the_map_also_exits_2(self):
        with tempfile.TemporaryDirectory() as td:
            self.make_repo(td, {
                "a": {"name": "@trellis/a"},
                "b": {"name": "@trellis/b", "devDependencies": {"@trellis/a": "workspace:*"}},
            })
            mp = self.write(td, self.tiny_map(deps_b=[]))
            self.assertEqual(run_cli("--check", "--map", str(mp), "--root", td).returncode, 2)

    def test_a_package_missing_from_the_map_exits_2(self):
        with tempfile.TemporaryDirectory() as td:
            self.make_repo(td, {"a": {"name": "@trellis/a"}, "b": {"name": "@trellis/b"}, "c": {"name": "@trellis/c"}})
            mp = self.write(td, self.tiny_map(deps_b=[]))
            self.assertEqual(run_cli("--check", "--map", str(mp), "--root", td).returncode, 2)

    def test_a_dependency_in_the_map_but_gone_from_package_json_exits_2(self):
        with tempfile.TemporaryDirectory() as td:
            self.make_repo(td, {"a": {"name": "@trellis/a"}, "b": {"name": "@trellis/b"}})
            mp = self.write(td, self.tiny_map(deps_b=["a"]))
            self.assertEqual(run_cli("--check", "--map", str(mp), "--root", td).returncode, 2)

    def test_a_source_import_of_an_undeclared_package_exits_2(self):
        with tempfile.TemporaryDirectory() as td:
            self.make_repo(td, {"a": {"name": "@trellis/a"}, "b": {"name": "@trellis/b"}})
            (Path(td) / "auxiliary/packages/b/src/x.ts").write_text('import { y } from "@trellis/a";\n')
            mp = self.write(td, self.tiny_map(deps_b=[]))
            self.assertEqual(run_cli("--check", "--map", str(mp), "--root", td).returncode, 2)

    def test_matching_map_exits_0(self):
        with tempfile.TemporaryDirectory() as td:
            self.make_repo(td, {
                "a": {"name": "@trellis/a"},
                "b": {"name": "@trellis/b", "dependencies": {"@trellis/a": "workspace:*"}},
            })
            mp = self.write(td, self.tiny_map(deps_b=["a"]))
            r = run_cli("--check", "--map", str(mp), "--root", td)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


class Cli(unittest.TestCase):
    def test_paths_print_bare_names_one_per_line(self):
        r = run_cli("--paths", "auxiliary/packages/pane/src/a.ts", "auxiliary/packages/aux-sdk/src/b.ts")
        self.assertEqual(r.returncode, 0, r.stderr)
        lines = r.stdout.splitlines()
        self.assertIn("pane", lines)
        self.assertIn("aux-sdk", lines)
        self.assertIn("mission", lines)
        self.assertNotIn("go", lines)
        self.assertEqual(len(lines), len(set(lines)))

    def test_filter_args_format_is_what_kheira_accept_takes(self):
        r = run_cli("--paths", "core/internal/x.go", "auxiliary/packages/pane/a.ts", "--filter-args")
        self.assertEqual(r.stdout.splitlines(), ["--filter", "go", "--filter", "@trellis/pane"])

    def test_unknown_path_on_the_command_line_prints_all_16(self):
        r = run_cli("--paths", "somewhere/else.txt")
        self.assertEqual(set(r.stdout.split()), ALL)

    def test_package_option_adds_dependents_of_the_named_package(self):
        r = run_cli("--paths", "--package", "tools")
        self.assertTrue({"tools", "skills", "agent-runtime", "aux-node"} <= set(r.stdout.split()))

    def test_unknown_package_name_exits_2(self):
        self.assertEqual(run_cli("--paths", "--package", "nope").returncode, 2)

    def test_no_arguments_exits_2(self):
        self.assertEqual(run_cli().returncode, 2)


class ChangedFrom(unittest.TestCase):
    def git(self, td, *a):
        return subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", *a], cwd=td, check=True,
                              capture_output=True, text=True).stdout.strip()

    def repo(self, td):
        self.git(td, "init", "-q", "-b", "main")
        for f in ("auxiliary/packages/pane/src/a.ts", "auxiliary/packages/mission/src/b.ts", "core/internal/c.go"):
            p = Path(td) / f
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("1\n")
        self.git(td, "add", "-A")
        self.git(td, "commit", "-qm", "base")
        return self.git(td, "rev-parse", "HEAD")

    def test_changed_from_builds_the_path_list_from_git_diff(self):
        with tempfile.TemporaryDirectory() as td:
            base = self.repo(td)
            (Path(td) / "auxiliary/packages/pane/src/a.ts").write_text("2\n")
            self.git(td, "commit", "-qam", "edit pane")
            r = run_cli("--changed-from", base, cwd=td)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(r.stdout.split(), ["pane"])

    def test_changed_from_sees_a_renamed_and_a_deleted_file(self):
        with tempfile.TemporaryDirectory() as td:
            base = self.repo(td)
            self.git(td, "rm", "-q", "core/internal/c.go")
            self.git(td, "mv", "auxiliary/packages/pane/src/a.ts", "auxiliary/packages/mission/src/a.ts")
            self.git(td, "commit", "-qm", "move")
            r = run_cli("--changed-from", base, cwd=td)
            self.assertEqual(set(r.stdout.split()), {"go", "pane", "mission"})

    def test_changed_from_an_unknown_file_runs_everything(self):
        with tempfile.TemporaryDirectory() as td:
            base = self.repo(td)
            (Path(td) / "weird.cfg").write_text("x\n")
            self.git(td, "add", "-A")
            self.git(td, "commit", "-qm", "weird")
            self.assertEqual(set(run_cli("--changed-from", base, cwd=td).stdout.split()), ALL)

    def test_changed_from_nothing_changed_prints_nothing_and_exits_0(self):
        with tempfile.TemporaryDirectory() as td:
            base = self.repo(td)
            r = run_cli("--changed-from", base, cwd=td)
            self.assertEqual((r.returncode, r.stdout), (0, ""))

    def test_changed_from_a_bad_commit_fails_loud_never_an_empty_list(self):
        with tempfile.TemporaryDirectory() as td:
            self.repo(td)
            r = run_cli("--changed-from", "deadbeef" * 5, cwd=td)
            self.assertEqual(r.returncode, 2)
            self.assertEqual(r.stdout, "")

    def test_changed_from_plus_package_unions_both(self):
        with tempfile.TemporaryDirectory() as td:
            base = self.repo(td)
            (Path(td) / "auxiliary/packages/pane/src/a.ts").write_text("2\n")
            self.git(td, "commit", "-qam", "edit pane")
            r = run_cli("--changed-from", base, "--package", "mission", cwd=td)
            self.assertEqual(set(r.stdout.split()), {"pane", "mission"})


if __name__ == "__main__":
    unittest.main()
