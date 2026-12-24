#!/usr/bin/env python3
"""Affected test set (v1.2.0 T8, R209: "not everything needs a full test every time").

Which packages must a change be tested in? The packages whose dirs hold a changed path, plus everything that
depends on them, transitively. The map is scripts/test_tiers.json (docs/test-tiers.md explains it). Standard
library only.

  test_tiers.py --changed-from <sha> [--package <name> ...] [--filter-args]
  test_tiers.py --paths <path> ... [--package <name> ...] [--filter-args]
  test_tiers.py --check [--map FILE] [--root DIR]

Output: the package names one per line, in the form ryzen-test.sh takes ("go" is the Go core lane). With
--filter-args the same list as kheira-accept arguments ("--filter" / "@trellis/<name>" per package).

Rules that keep it safe:
  * a path in no lane runs EVERY package (fail safe, never a silent skip);
  * a path in the shared lane (both sides read it) runs every package too;
  * a path in the ignore lane (.trail/, .sf/, scripts/v*_cards.py kanban plan files, docs/test-tiers.md) runs nothing;
    the map, this helper and the runner library are NOT in it: they decide which tests run, so a change there runs
    every package;
  * --changed-from with a commit git cannot read exits 2 and prints nothing, never an empty list;
  * --check exits 2 when the map and the real package.json files disagree (package or dependency missing from
    the map, stale in the map, or an @trellis/* import in a package's sources that its package.json does not
    declare).
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import subprocess
import sys
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
DEFAULT_MAP = SCRIPTS_DIR / "test_tiers.json"

DEP_KINDS = ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies")
SOURCE_SUFFIXES = {".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"}
IMPORT_RE = re.compile(r"""['"]@trellis/([a-z0-9][a-z0-9-]*)""")


def load_map(path=None) -> dict:
    with open(path or DEFAULT_MAP, encoding="utf-8") as f:
        return json.load(f)


def core_name(m: dict) -> str:
    return m["core"]["name"]


def all_names(m: dict) -> list[str]:
    """Every lane name: the workspace packages and the core lane, sorted."""
    return sorted([*m["packages"], core_name(m)])


def _under(path: str, dirs) -> bool:
    """True when `path` is inside one of `dirs`. An entry with a '*' is a one-level glob (scripts/*.py: same
    depth, no deeper), the rest are directory prefixes, one without a '*' or a trailing slash is a file."""
    for d in dirs:
        if "*" in d:
            if path.count("/") == d.count("/") and fnmatch.fnmatchcase(path, d):
                return True
        elif d.endswith("/"):
            if path.startswith(d):
                return True
        elif path == d or path.startswith(d + "/"):  # one file, or a dir written without the slash
            return True
    return False


def lane_of(path: str, m: dict):
    """-> ('ignore'|'shared'|'core'|'package'|'unknown', package-name-or-None)."""
    path = path.replace("\\", "/")
    while path.startswith("./"):
        path = path[2:]
    if _under(path, m.get("ignore", [])):
        return "ignore", None
    if _under(path, m.get("shared", {}).get("dirs", [])):
        return "shared", None
    if _under(path, m["core"]["dirs"]):
        return "core", core_name(m)
    for name, p in m["packages"].items():
        if _under(path, p["dirs"]):
            return "package", name
    return "unknown", None


def dependents_of(m: dict, name: str) -> set[str]:
    """Every package that depends on `name`, directly or through others (not `name` itself)."""
    rev: dict[str, set[str]] = {}
    for n, p in m["packages"].items():
        for d in p["deps"]:
            rev.setdefault(d, set()).add(n)
    seen: set[str] = set()
    todo = [name]
    while todo:
        for n in rev.get(todo.pop(), ()):
            if n not in seen:
                seen.add(n)
                todo.append(n)
    seen.discard(name)
    return seen


def affected(paths, m: dict, extra=()) -> list[str]:
    """The sorted lane names to test for these changed paths, plus `extra` package names (a card's own packages)
    with their dependents. Unknown or shared path -> every lane."""
    hit: set[str] = set()
    for name in extra:
        if name != core_name(m) and name not in m["packages"]:
            raise ValueError(f"unknown package {name!r}")
        hit.add(name)
    for path in paths:
        lane, name = lane_of(path, m)
        if lane in ("unknown", "shared"):
            return all_names(m)
        if lane == "ignore":
            continue
        hit.add(name)
    out = set(hit)
    for name in hit:
        if name in m["packages"]:
            out |= dependents_of(m, name)
    return sorted(out)


# ---- --check -----------------------------------------------------------------------------------------------

def _real_packages(root: Path) -> dict[str, dict]:
    """dir name -> {"name": "<pkg name>", "deps": set of @trellis/* names (bare), "imports": same from sources}."""
    out = {}
    for pj in sorted((root / "auxiliary" / "packages").glob("*/package.json")):
        d = pj.parent
        j = json.loads(pj.read_text(encoding="utf-8"))
        deps = set()
        for kind in DEP_KINDS:
            for dep in j.get(kind, {}):
                if dep.startswith("@trellis/"):
                    deps.add(dep[len("@trellis/"):])
        imports = set()
        for dirpath, dirnames, filenames in os.walk(d):
            dirnames[:] = [x for x in dirnames if x != "node_modules"]
            for fn in filenames:
                if Path(fn).suffix in SOURCE_SUFFIXES:
                    try:
                        text = Path(dirpath, fn).read_text(encoding="utf-8", errors="replace")
                    except OSError:
                        continue
                    imports.update(IMPORT_RE.findall(text))
        out[d.name] = {"name": j.get("name", ""), "deps": deps, "imports": imports}
    return out


def check(m: dict, root: Path) -> list[str]:
    """Problems between the map and the real package.json files and sources; [] when they agree."""
    problems = []
    real = _real_packages(root)
    for d, r in real.items():
        if d not in m["packages"]:
            problems.append(f"package {d} exists but is not in the map")
            continue
        mapped = set(m["packages"][d]["deps"])
        for dep in sorted(r["deps"] - mapped):
            problems.append(f"{d} depends on {dep} (package.json) but the map does not list it")
        for dep in sorted(mapped - r["deps"]):
            problems.append(f"{d} lists {dep} in the map but package.json no longer depends on it")
        for dep in sorted(r["imports"] - r["deps"] - {d}):
            problems.append(f"{d} imports @trellis/{dep} in its sources but package.json does not declare it")
        if f"auxiliary/packages/{d}/" not in m["packages"][d]["dirs"]:
            problems.append(f"{d}: the map's dirs do not include auxiliary/packages/{d}/")
    for n, p in m["packages"].items():
        if n not in real:
            problems.append(f"package {n} is in the map but has no auxiliary/packages/{n}/package.json")
        for dep in p["deps"]:
            if dep not in m["packages"]:
                problems.append(f"{n} lists unknown dependency {dep} in the map")
    return problems


# ---- command line ------------------------------------------------------------------------------------------

def changed_paths(sha: str, cwd=None) -> list[str]:
    """Paths changed since `sha` (committed, staged and unstaged), renames reported as both ends."""
    cmd = ["git", "diff", "--name-status", "--no-renames", "-z", sha, "--"]
    r = subprocess.run(cmd, cwd=cwd, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.decode(errors="replace").strip() or f"git diff exited {r.returncode}")
    parts = r.stdout.decode().split("\0")
    return [p for p in parts[1::2] if p]  # name-status -z alternates status, path


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Which test packages does a change affect?")
    ap.add_argument("--changed-from", metavar="SHA", help="paths come from git diff against this commit")
    ap.add_argument("--paths", nargs="*", metavar="PATH", help="paths given on the command line")
    ap.add_argument("--package", action="append", default=[], metavar="NAME",
                    help="a package the card owns: tested together with its dependents (repeatable)")
    ap.add_argument("--filter-args", action="store_true", help="print kheira-accept arguments instead of names")
    ap.add_argument("--check", action="store_true", help="compare the map with the real package.json files")
    ap.add_argument("--map", default=str(DEFAULT_MAP), help="the tiers map (default scripts/test_tiers.json)")
    ap.add_argument("--root", default=str(REPO_ROOT), help="repo root for --check")
    args = ap.parse_args(argv)
    m = load_map(args.map)

    if args.check:
        problems = check(m, Path(args.root))
        for p in problems:
            print("test_tiers --check:", p, file=sys.stderr)
        if problems:
            return 2
        print(f"test_tiers --check: ok ({len(m['packages'])} packages)")
        return 0

    if args.changed_from is None and args.paths is None and not args.package:
        ap.print_usage(sys.stderr)
        print("test_tiers: give --changed-from <sha>, --paths <path>... , --package <name> or --check", file=sys.stderr)
        return 2
    paths = list(args.paths or [])
    if args.changed_from is not None:
        try:
            paths += changed_paths(args.changed_from)
        except RuntimeError as e:
            print(f"test_tiers: cannot read the change list from {args.changed_from}: {e}", file=sys.stderr)
            return 2
    try:
        names = affected(paths, m, extra=args.package)
    except ValueError as e:
        print(f"test_tiers: {e}", file=sys.stderr)
        return 2
    if args.filter_args:
        for n in names:
            print("--filter")
            print(n if n == core_name(m) else f"@trellis/{n}")
    else:
        for n in names:
            print(n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
