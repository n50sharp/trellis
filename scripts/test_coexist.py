#!/usr/bin/env python3
"""Spec 013 T177: every unit, service, user prefix, dir and tag Trellis defines starts with trellis."""
import pathlib, re, sys

root = pathlib.Path(__file__).resolve().parent.parent
bad = []

def leaf(name):
    return re.split(r"[/\\:]", name.rstrip("/\\"))[-1]

def need(name, where):
    if not leaf(name).lower().startswith("trellis"):
        bad.append(f"{where}: {name}")

for f in (root / "packaging").rglob("*.service"):
    need(f.name, str(f))
for f in (root / "packaging").rglob("*"):
    if f.is_file() and f.suffix in (".ps1", ".sh", ".service") or f.name in ("postinst", "prerm"):
        t = f.read_text(errors="ignore")
        for m in re.finditer(r"(?:^|\s)UNIT=([\w.@-]+)", t):
            need(m.group(1), str(f))
        for m in re.finditer(r"New-Service\s+-Name\s+['\"]?(\w+)", t):
            need(m.group(1), str(f))
        for m in re.finditer(r"/(?:opt|etc|var/lib)/([\w.-]+)", t):
            if m.group(1) in ("passwd", "group", "shadow", "subuid", "subgid", "sudoers", "os-release", "systemd", "sudoers.d"):
                continue
            need(m.group(1), str(f))
for f in (root / "core").rglob("*.go"):
    if f.name.endswith("_test.go"):
        continue
    t = f.read_text(errors="ignore")
    for m in re.finditer(r"OSUserPrefix\s*=\s*\"([^\"]+)\"", t):
        need(m.group(1), str(f))
    for m in re.finditer(r"return \"(trellis-[\w-]*)\" \+", t):
        pass
    for m in re.finditer(r"\"tag:([\w-]+)", t):
        need(m.group(1), str(f))
if bad:
    print("identifiers without the trellis prefix:\n  " + "\n  ".join(bad))
    sys.exit(1)
print("coexist: all identifiers carry the trellis prefix")
