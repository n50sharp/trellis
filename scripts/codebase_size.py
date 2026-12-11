#!/usr/bin/env python3
"""Codebase size per Kheira version (Cheng 11 Dec 2026: "I think it important to house keep the codebase. Take the
size of the codebase for every future version." / "Track the size").

Counts git-tracked files at a ref (no checkout, reads blobs with git), split into product code, tests, UI, docs and
other, and appends one row per version to docs/codebase-size.md (replacing an existing row for the same version).

usage: codebase_size.py <version> <git-ref> [--installer FILE_OR_RELEASE_DIR]   e.g. codebase_size.py 1.1.2 HEAD
       codebase_size.py --show
Run by ~/trellis-demo/chain-v<ver>.sh after the release commit (every future version).
"""
import os
import re
import subprocess
import sys
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, "docs", "codebase-size.md")
CODE_EXT = {".go", ".ts", ".mjs", ".js", ".py", ".ps1", ".sh", ".rs"}
UI_EXT = {".html", ".css"}
SKIP = re.compile(r"(^|/)(node_modules|vendor|testdata|dist)/|\.lock$|pnpm-lock\.yaml$|go\.sum$|\.(png|jpg|jpeg|gif|ico|svg|woff2?|ttf|zip|gz|exe|dll|bin|wasm)$")
TEST = re.compile(r"(_test\.go$|\.test\.(ts|mjs|js)$|\.static\.test\.ts$|(^|/)tests?/|_test\.py$|(^|/)test_[^/]*\.py$)")
HEADER = ("| Version | Date | Commit | Files | Product code lines | Test lines | UI lines (html/css) | Docs lines | "
          "Other lines | Total lines | Repo MB | Release MB |")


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
    c = {"code": 0, "test": 0, "ui": 0, "docs": 0, "other": 0}
    i = 0
    for _, path in blobs:
        nl = p.index(b"\n", i)
        size = int(p[i:nl].split()[2])
        body = p[nl + 1: nl + 1 + size]
        i = nl + 1 + size + 1
        lines = body.count(b"\n")
        ext = os.path.splitext(path)[1].lower()
        if TEST.search(path):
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
           f"{c['other']:,} | {sum(c.values()):,} | {nbytes / 1e6:.1f} | {inst} |")
    head = ("# Kheira codebase size per version\n\n"
            "Cheng 11 Dec 2026: \"I think it important to house keep the codebase. Take the size of the codebase for "
            "every future version.\" Measured by scripts/codebase_size.py at each release commit (git-tracked files; "
            "lock files, images, node_modules, vendor and testdata left out). Tests = *_test.go, *.test.ts/mjs, "
            "tests/ folders.\n\n" + HEADER + "\n|" + "---|" * 12 + "\n")
    old = open(OUT).read() if os.path.exists(OUT) else head
    lines = [l for l in old.splitlines() if not l.startswith(f"| {ver} |")]
    k = next(n for n, l in enumerate(lines) if l.startswith("|---"))
    def vkey(l):
        return [int(x) for x in re.findall(r"\d+", l.split("|")[1])[:3]]
    data = sorted(lines[k + 1:] + [row], key=vkey)
    body = "\n".join(lines[:k + 1] + data) + "\n"
    if not body.startswith("# "):
        body = head + body
    open(OUT, "w").write(body)
    print(row)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--show"]:
        print(open(OUT).read())
        sys.exit(0)
    a = sys.argv[1:]
    inst = None
    if "--installer" in a:
        k = a.index("--installer"); inst = a[k + 1]; del a[k:k + 2]
    write_row(a[0], a[1], inst)
