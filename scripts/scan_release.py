#!/usr/bin/env python3
"""
scan_release.py -- V1 release leak scan before signing (docs/82-vaos-code-and-build.md section 4 V1).

Reuses design, regex patterns, _iter_files, _redact, and external owner denylist
handling from:
  - /home/ngom/mission-control/release/scripts/scan_release.py (scan, _iter_files, _redact)
  - /home/ngom/mission-control/scripts/export_release.py (external owner denylist)

Walks a staged release directory (including the contents of *.tar archives such
as aux-<os>-<arch>.tar) and fails non-zero on any hit in:
  * /home/<user> and C:\\Users\\<user> paths
  * personal tailnet hostnames (*.ts.net)
  * RFC1918 and CGNAT IPv4 addresses (10/8, 172.16/12, 192.168/16, 100.64/10)
  * Telegram chat/group IDs (-100...)
  * wallet addresses (ETH 0x..., BTC base58/bech32)
  * API keys / bot tokens / keyed secrets (sk-..., bot tokens, key=value)
  * owner terms from external denylist (~/.config/kheira-release/denylist.txt)

V1b (v1.1.0): hex hash digests (manifest sha256, git commit ids) are not BTC addresses (idea from Hermes
agent/redact.py _HASH_ALGO_NAMES: an algorithm:digest label is never a credential); an allow rule may name the
exact matched value so a docs example never opens a whole file; --prune-dev-files drops our test code, test
fixtures, node_modules/.ignored and pnpm's state files (they hold the build box's home path) from the aux bundle.

Usage:
    python3 -I scripts/scan_release.py [root] [--allow FILE] [--denylist FILE]
    python3 -I scripts/scan_release.py --prune-dev-files BUNDLE_DIR

Exit codes:
    0  no hits (clean)
    1  one or more hits (release blocked)
    2  usage / IO / allowlist syntax error
"""

import argparse
import fnmatch
import os
import re
import shutil
import sys
import tarfile
from pathlib import Path

DEFAULT_DENYLIST = os.path.expanduser("~/.config/kheira-release/denylist.txt")
DEFAULT_ALLOWLIST = str(Path(__file__).resolve().parent / "release-scan-allow.txt")

_REGEXES = [
    # RFC1918 10/8, 192.168/16, 172.16/12 plus CGNAT 100.64/10 (tailnet).
    ("private_ip", re.compile(
        r"\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
        r"|192\.168\.\d{1,3}\.\d{1,3}"
        r"|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}"
        r"|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b"
    )),
    # Telegram supergroup / channel chat IDs (-100...).
    ("telegram_group_id", re.compile(r"(?<![\d-])-100\d{7,}(?!\d)")),
    # Personal tailnet hostnames (*.ts.net).
    ("tailnet_host", re.compile(r"\b[a-z0-9][a-z0-9.-]*\.ts\.net\b", re.IGNORECASE)),
    # Absolute home paths that are not generic placeholders.
    ("home_path", re.compile(r"/home/(?!user\b|USER\b|username\b|\$|:)[A-Za-z0-9._-]+")),
    ("windows_user_path", re.compile(r"[A-Za-z]:\\{1,2}Users\\{1,2}[A-Za-z0-9._-]+")),
    # Wallet addresses.
    ("wallet_eth", re.compile(r"\b0x[a-fA-F0-9]{40}\b")),
    ("wallet_btc", re.compile(r"\b(?:bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b")),
    # Tokens / keys.
    ("openai_key", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")),
    ("telegram_bot_token", re.compile(r"\b\d{8,10}:[A-Za-z0-9_-]{30,}\b")),
    ("keyed_secret", re.compile(
        r"(?i)\b(api[_-]?key|secret|passwd|password|access[_-]?token|bot[_-]?token)"
        r"\b\s*[:=]\s*[\"'][^\"']{12,}[\"']"
    )),
]

# V1b: a hex hash digest (md5/sha1/sha256 length) is not a wallet address. A real bech32 address cannot be all hex:
# its witness version letter after "bc1" is q (v0) or p (v1), and the bech32 alphabet has no "b" or "1".
_HEX_DIGEST_RE = re.compile(r"[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64}")


def _is_hash_digest(category, text):
    return category == "wallet_btc" and _HEX_DIGEST_RE.fullmatch(text) is not None


_SKIP_DIRS = {".git", "__pycache__", ".pytest_cache", ".venv", "venv"}
_SKIP_SUFFIXES = (
    ".pyc", ".pyo", ".png", ".jpg", ".jpeg", ".gif", ".ico",
    ".woff", ".woff2", ".ttf", ".zip", ".gz", ".pdf",
    ".deb", ".exe", ".dll", ".so", ".dylib", ".node", ".onnx", ".db", ".wasm",
)


def _redact(text):
    """Never print a full secret value: keep first/last 2 chars."""
    text = text.strip()
    if len(text) <= 6:
        return text[:2] + "*" * max(len(text) - 2, 1)
    return text[:2] + "*" * (len(text) - 4) + text[-2:]


def _iter_files(root):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in _SKIP_DIRS)
        for name in sorted(filenames):
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            if name.endswith(".tar"):
                yield rel, full, True
                continue
            if name.endswith(_SKIP_SUFFIXES):
                continue
            yield rel, full, False


def load_allowlist(path, required=False):
    if not os.path.isfile(path):
        if required:
            raise ValueError(f"allowlist file not found: {path}")
        return []
    rules = []
    with open(path, "r", encoding="utf-8") as f:
        for lineno, raw in enumerate(f, 1):
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            rule_part, sep, reason = line.partition("#")
            if not sep or not reason.strip():
                raise ValueError(f"{path}:{lineno}: allowlist line missing '# <reason>'")
            parts = rule_part.split()
            if len(parts) not in (2, 3):
                raise ValueError(f"{path}:{lineno}: expected '<path-glob> <pattern-id> [<exact-value>] # <reason>'")
            path_glob, pattern_id = parts[0], parts[1]
            value = parts[2] if len(parts) == 3 else None
            if path_glob in {"*", "**", "**/*"} or pattern_id in {"*", "all"}:
                raise ValueError(f"{path}:{lineno}: blanket skip is not allowed")
            rules.append((path_glob, pattern_id, value))
    return rules


def load_denylist(path):
    if not os.path.isfile(path):
        print(f"scan_release: denylist not found at {path}; running generic rules only")
        return []
    pats = []
    with open(path, "r", encoding="utf-8") as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith("#") or line.lower() == "[guard]":
                continue
            if line.startswith("cs:"):
                term = line[3:]
                if term:
                    pats.append(re.compile(re.escape(term)))
            else:
                pats.append(re.compile(re.escape(line), re.IGNORECASE))
    return pats


def _is_allowed(rel, category, text, allow_rules):
    """A rule allows a hit when its glob matches the path, its id the category and, if it names one, the exact value."""
    return any(
        pattern_id == category and fnmatch.fnmatch(rel, path_glob) and (value is None or value == text)
        for path_glob, pattern_id, value in allow_rules
    )


def _scan_lines(rel, lines, denylist_pats, allow_rules):
    hits = []
    for lineno, line in enumerate(lines, 1):
        for category, rx in _REGEXES:
            for m in rx.finditer(line):
                text = m.group(0)
                if _is_hash_digest(category, text):
                    continue
                if not _is_allowed(rel, category, text, allow_rules):
                    hits.append((rel, lineno, category, _redact(text)))
        for rx in denylist_pats:
            for m in rx.finditer(line):
                if not _is_allowed(rel, "owner_denylist", m.group(0), allow_rules):
                    hits.append((rel, lineno, "owner_denylist", _redact(m.group(0))))
    return hits


def scan(root, allow_rules=(), denylist_pats=()):
    hits = []
    for rel, full, is_tar in _iter_files(root):
        if is_tar:
            try:
                with tarfile.open(full, "r:*") as tf:
                    for member in tf.getmembers():
                        if not member.isfile():
                            continue
                        member_rel = member.name.lstrip("./")
                        if member_rel.endswith(_SKIP_SUFFIXES):
                            continue
                        extracted = tf.extractfile(member)
                        if extracted is None:
                            continue
                        try:
                            text = extracted.read().decode("utf-8", errors="strict")
                        except UnicodeDecodeError:
                            continue
                        hits.extend(_scan_lines(
                            f"{rel}/{member_rel}",
                            text.splitlines(),
                            denylist_pats,
                            allow_rules,
                        ))
            except (tarfile.TarError, OSError):
                continue
            continue

        try:
            with open(full, "r", encoding="utf-8", errors="strict") as f:
                lines = f.read().splitlines()
        except (UnicodeDecodeError, OSError):
            continue
        hits.extend(_scan_lines(rel, lines, denylist_pats, allow_rules))
    return hits


# V1b: what never ships in the aux bundle. Test files and fixtures only in OUR packages (packages/<name>/ and the
# node_modules/@trellis/<name>/ copies); a third-party package's files are left alone. No runtime file imports
# test-harness.ts or fixtures.ts (checked with grep on 10 Dec 2026), so they go too.
_TEST_FILE_RE = re.compile(r"\.test\.(?:ts|mts|cts|js|mjs|cjs)$")
_DEV_SRC_FILES = {"src/test-harness.ts", "src/test-harness.js", "src/fixtures.ts", "src/fixtures.js"}
_PNPM_STATE_RE = re.compile(r"^(?:\.modules\.yaml|\.pnpm-workspace-state[^/]*\.json)$")


def _our_package_path(parts):
    """The path inside our own package (packages/<name>/... or node_modules/@trellis/<name>/...), else None."""
    nm = max((i for i, p in enumerate(parts) if p == "node_modules"), default=-1)
    if nm == -1:
        return parts[2:] if len(parts) > 2 and parts[0] == "packages" else parts
    if len(parts) > nm + 3 and parts[nm + 1] == "@trellis":
        return parts[nm + 3:]
    return None


def prune_dev_files(root):
    """Delete test code, fixtures, node_modules/.ignored and pnpm state files under root. Returns the paths removed."""
    removed = []
    for dirpath, dirnames, filenames in os.walk(root):
        if os.path.basename(dirpath) == "node_modules" and ".ignored" in dirnames:
            ignored = os.path.join(dirpath, ".ignored")
            removed.append(os.path.relpath(ignored, root).replace(os.sep, "/") + "/")
            shutil.rmtree(ignored)
            dirnames.remove(".ignored")
        for name in filenames:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            parts = rel.split("/")
            drop = False
            if len(parts) >= 2 and parts[-2] == "node_modules" and _PNPM_STATE_RE.match(name):
                drop = True
            else:
                inner = _our_package_path(parts)
                if inner is not None and (_TEST_FILE_RE.search(name) or "/".join(inner) in _DEV_SRC_FILES):
                    drop = True
            if drop:
                os.remove(full)
                removed.append(rel)
    return removed


def main(argv):
    parser = argparse.ArgumentParser(description="Scan a staged release tree for PII/secret leaks.")
    parser.add_argument("root", nargs="?", default=".", help="Staged release directory to scan")
    parser.add_argument("--allow", default=None, help="Allowlist file (<path-glob> <pattern-id> # <reason>)")
    parser.add_argument("--denylist", default=DEFAULT_DENYLIST, help="External owner denylist file")
    parser.add_argument("--prune-dev-files", action="store_true",
                        help="Instead of scanning: delete test code and build state from the aux bundle dir <root>")
    args = parser.parse_args(argv[1:])

    if args.prune_dev_files:
        root = os.path.abspath(args.root)
        if not os.path.isdir(root):
            print(f"error: not a directory: {root}", file=sys.stderr)
            return 2
        removed = prune_dev_files(root)
        print(f"scan_release: left {len(removed)} test/dev file(s) out of {root}")
        return 0

    root = os.path.abspath(args.root)
    if not os.path.isdir(root):
        print(f"error: not a directory: {root}", file=sys.stderr)
        return 2

    allow_path = args.allow if args.allow is not None else DEFAULT_ALLOWLIST
    try:
        allow_rules = load_allowlist(allow_path, required=(args.allow is not None))
    except ValueError as err:
        print(f"error: {err}", file=sys.stderr)
        return 2

    denylist_pats = load_denylist(os.path.expanduser(args.denylist))
    hits = scan(root, allow_rules=allow_rules, denylist_pats=denylist_pats)
    for rel, lineno, category, preview in hits:
        print(f"{rel}:{lineno}: [{category}] {preview}")

    print(f"scan_release: {len(hits)} hit(s) in {root}")
    if hits:
        print("RESULT: BLOCKED -- release leak scan failed.")
        return 1
    print("RESULT: CLEAN -- release leak scan passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
