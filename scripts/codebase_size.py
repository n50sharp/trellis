#!/usr/bin/env python3
"""Codebase size per Kheira version (Cheng 11 Dec 2026: "I think it important to house keep the codebase. Take the
size of the codebase for every future version." / "Track the size").

Counts git-tracked files at a ref (no checkout, reads blobs with git), split into product code, tests, UI, docs and
other, and appends one row per version to docs/codebase-size.md (replacing an existing row for the same version).

Factory card scripts (scripts/*_cards.py, scripts/*_card.py) are plan, not Kheira: they get their own "Plan lines"
column and are not counted as product code.

Size ceilings (v1.2.0 H8): scripts/codebase_size_budget.json holds a ceiling for product lines, test lines, total lines
and release MB. A new row that is over a ceiling fails (exit 1, one plain line per column) unless CHANGELOG.md has a
row that starts with "| size |" and names that version, giving the reason. Writing a row runs the same check, so the
release chain stops by itself.

usage: codebase_size.py <version> <git-ref> [--installer FILE_OR_RELEASE_DIR]   e.g. codebase_size.py 1.1.2 HEAD
       codebase_size.py --check [version]     (default: the newest row)
       codebase_size.py --show
Test overrides for any form: --repo DIR  --size-file FILE  --budget FILE  --changelog FILE
Run by ~/trellis-demo/chain-v<ver>.sh after the release commit (every future version).
"""
import json
import os
import re
import subprocess
import sys
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, "docs", "codebase-size.md")
BUDGET = os.path.join(REPO, "scripts", "codebase_size_budget.json")
CHANGELOG = os.path.join(REPO, "CHANGELOG.md")
CODE_EXT = {".go", ".ts", ".mjs", ".js", ".py", ".ps1", ".sh", ".rs"}
UI_EXT = {".html", ".css"}
SKIP = re.compile(r"(^|/)(node_modules|vendor|testdata|dist)/|\.lock$|pnpm-lock\.yaml$|go\.sum$|\.(png|jpg|jpeg|gif|ico|svg|woff2?|ttf|zip|gz|exe|dll|bin|wasm)$")
PLAN = re.compile(r"^scripts/[^/]*_cards?\.py$")  # factory card scripts: plan, not product
TEST = re.compile(r"(_test\.go$|\.test\.(ts|mjs|js)$|\.static\.test\.ts$|(^|/)tests?/|_test\.py$|(^|/)test_[^/]*\.py$)")
HEADER = ("| Version | Date | Commit | Files | Product code lines | Test lines | UI lines (html/css) | Docs lines | "
          "Other lines | Plan lines | Total lines | Repo MB | Release MB |")
NCOLS = 13
# budget key -> table column it limits
CEILINGS = {"product_lines": "Product code lines", "test_lines": "Test lines", "total_lines": "Total lines",
            "release_mb": "Release MB"}


def git(*a):
    return subprocess.run(["git", "-C", REPO, *a], capture_output=True, check=True).stdout


def measure(ref):
    ref = ref + "^{commit}"
    sha = git("rev-parse", "--short=8", ref).decode().strip()
    when = git("show", "-s", "--format=%cs", ref).decode().strip()
    rows = git("ls-tree", "-r", "-l", ref).decode(errors="replace").splitlines()
    files, total_bytes, blobs = 0, 0, []
    for r in rows:
        meta, path = r.split("\t", 1)
        _, kind, obj, size = meta.split()
        if kind != "blob" or SKIP.search(path):
            continue
        files += 1
        total_bytes += int(size) if size.isdigit() else 0
        blobs.append((obj, path))
    # line counts via one cat-file batch
    p = subprocess.run(["git", "-C", REPO, "cat-file", "--batch"], input="\n".join(o for o, _ in blobs).encode(),
                       capture_output=True, check=True).stdout
    c = {"code": 0, "test": 0, "ui": 0, "docs": 0, "other": 0, "plan": 0}
    i = 0
    for _, path in blobs:
        nl = p.index(b"\n", i)
        size = int(p[i:nl].split()[2])
        body = p[nl + 1: nl + 1 + size]
        i = nl + 1 + size + 1
        lines = body.count(b"\n")
        ext = os.path.splitext(path)[1].lower()
        if PLAN.search(path):
            c["plan"] += lines
        elif TEST.search(path):
            c["test"] += lines
        elif ext in CODE_EXT:
            c["code"] += lines
        elif ext in UI_EXT:
            c["ui"] += lines
        elif ext in (".md", ".txt"):
            c["docs"] += lines
        else:
            c["other"] += lines
    return sha, when, files, total_bytes, c


def write_row(ver, ref, installer=None):
    sha, when, files, nbytes, c = measure(ref)
    inst = "-"
    if installer and os.path.isdir(installer):
        inst = f"{sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(installer) for f in fs) / 1e6:.1f}"
    elif installer and os.path.exists(installer):
        inst = f"{os.path.getsize(installer) / 1e6:.1f}"
    row = (f"| {ver} | {when} | {sha} | {files:,} | {c['code']:,} | {c['test']:,} | {c['ui']:,} | {c['docs']:,} | "
           f"{c['other']:,} | {c['plan']:,} | {sum(c.values()):,} | {nbytes / 1e6:.1f} | {inst} |")
    head = ("# Kheira codebase size per version\n\n"
            "Cheng 11 Dec 2026: \"I think it important to house keep the codebase. Take the size of the codebase for "
            "every future version.\" Measured by scripts/codebase_size.py at each release commit (git-tracked files; "
            "lock files, images, node_modules, vendor and testdata left out). Tests = *_test.go, *.test.ts/mjs, "
            "tests/ folders. Plan lines = factory card scripts (scripts/*_cards.py, scripts/*_card.py), not product code. "
            "Ceilings: scripts/codebase_size_budget.json.\n\n" + HEADER + "\n|" + "---|" * NCOLS + "\n")
    old = open(OUT).read() if os.path.exists(OUT) else head
    lines = [l for l in old.splitlines() if not l.startswith(f"| {ver} |")]
    k = next(n for n, l in enumerate(lines) if l.startswith("|---"))
    lines = upgrade(lines, k)
    def vkey(l):
        return [int(x) for x in re.findall(r"\d+", l.split("|")[1])[:3]]
    data = sorted(lines[k + 1:] + [row], key=vkey)
    body = "\n".join(lines[:k + 1] + data) + "\n"
    if not body.startswith("# "):
        body = head + body
    open(OUT, "w").write(body)
    print(row)
    return row


def cells(line):
    return [x.strip() for x in line.strip().strip("|").split("|")]


def upgrade(lines, k):
    """Old files have 12 columns (no Plan lines): add it, '-' for the old rows (not measured then)."""
    names = cells(lines[k - 1])
    if "Plan lines" in names:
        return lines
    at = names.index("Other lines") + 1
    out = list(lines)
    out[k - 1] = HEADER
    out[k] = "|" + "---|" * NCOLS
    for n in range(k + 1, len(out)):
        if out[n].startswith("|"):
            c = cells(out[n])
            c.insert(at, "-")
            out[n] = "| " + " | ".join(c) + " |"
    return out


def number(text):
    try:
        return float(text.replace(",", ""))
    except ValueError:
        return None  # '-' = not measured


def has_reason(ver, changelog):
    """A CHANGELOG row that starts '| size |' and names this exact version (1.2.1 is not 1.2.10)."""
    if not os.path.exists(changelog):
        return False
    tok = re.compile(r"(?<![\d.])" + re.escape(ver) + r"(?!\d|\.\d)")
    with open(changelog, encoding="utf-8") as f:
        return any(l.startswith("| size |") and tok.search(l) for l in f.read().splitlines())


def check(ver=None):
    """Plain problem lines; empty list = fine."""
    if not os.path.exists(OUT):
        return [f"size check: {OUT} not found"]
    with open(OUT, encoding="utf-8") as f:
        lines = f.read().splitlines()
    k = next((n for n, l in enumerate(lines) if l.startswith("|---")), None)
    if k is None:
        return [f"size check: no size table in {OUT}"]
    names = cells(lines[k - 1])
    rows = [dict(zip(names, cells(l))) for l in lines[k + 1:] if l.startswith("|")]
    if not rows:
        return ["size check: no rows in the size table"]
    row = rows[-1] if ver is None else next((r for r in rows if r.get("Version") == ver), None)
    if row is None:
        return [f"size check: no row for version {ver} in {OUT}"]
    ver = row["Version"]
    with open(BUDGET, encoding="utf-8") as f:
        budget = json.load(f)
    over = []
    for key, col in CEILINGS.items():
        have, cap = number(row.get(col, "-")), budget.get(key)
        if have is not None and cap is not None and have > cap:
            over.append(f"size check: version {ver} {col} is {row[col]}, over its ceiling of {cap:g}")
    if over and has_reason(ver, CHANGELOG):
        return []
    if over:
        over.append(f"size check: CHANGELOG.md has no '| size |' row for {ver} giving the reason; add one, or "
                    f"raise scripts/codebase_size_budget.json with the owner's OK")
    return over


def take(a, flag):
    if flag in a:
        k = a.index(flag)
        v = a[k + 1]
        del a[k:k + 2]
        return v
    return None


def main(a):
    global REPO, OUT, BUDGET, CHANGELOG
    REPO = take(a, "--repo") or REPO
    OUT = take(a, "--size-file") or OUT
    BUDGET = take(a, "--budget") or BUDGET
    CHANGELOG = take(a, "--changelog") or CHANGELOG
    if a[:1] == ["--show"]:
        print(open(OUT).read())
        return 0
    if a[:1] == ["--check"]:
        problems = check(a[1] if len(a) > 1 else None)
    else:
        inst = take(a, "--installer")
        problems = check(write_row(a[0], a[1], inst).split("|")[1].strip())
    for p in problems:
        print(p, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
