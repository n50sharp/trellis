#!/usr/bin/env python3
"""Pins the secret-masking tables of the pane driver and the browser add-on equal (v1.2.0 N8).

The two packages carry hand copies of the same definitions (the add-on has no shared runtime: its build strips types
per file, so a shared import is not possible). A drift in secret masking would be silent, so this test reads both
sources, pulls out each named top-level definition, drops comments and the `export` keyword, and demands they match.

Where the two copies differ TODAY they are listed in EXPECTED_DIFFERENT with the reason. That list is pinned too:
if two copies there become equal, the test fails and asks for the entry to be removed. Product code is not changed
here; each listed difference is an owner decision (see the card's handoff).

Run: python3 -I scripts/test_mask_parity.py   (stdlib only; ci.sh picks it up via unittest discover)
"""
import re
import shutil
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PANE = "aux/packages/pane/src/driver"
EXT = "aux/packages/browser-ext/src"

# (pane file, add-on file, definitions that must be identical, {definition: why they differ today})
PAIRS = {
    "netcapture": (
        f"{PANE}/netcapture.ts",
        f"{EXT}/netcapture.ts",
        [
            "ASSET_EXT", "DENY_RESOURCE", "DENY_MIME", "ANALYTICS", "SCRIPTED",
            "MASK", "SENSITIVE_KEY", "SENSITIVE_HEADER", "luhn", "looksSecret",
            "maskText", "walk", "maskBody", "maskUrl", "maskHeaders",
        ],
        {},
    ),
    "sensitive": (
        f"{PANE}/sensitive.ts",
        f"{EXT}/sensitive.ts",
        [
            "SENSITIVE_AUTOCOMPLETE_RE", "PAYMENT_FIELD_RE", "CREDENTIAL_FIELD_RE", "MFA_FIELD_RE",
            "TOKEN_VALUE_PATTERNS", "REDACT_ASSIGNMENT_RE", "compactText", "SensitiveFieldKind",
            "detectSensitiveField", "isSensitiveTarget",
        ],
        {
            "TargetMetadata": "pane has four more fields (formAction, buttonText, inFrame, identity); the add-on has none of them",
            "targetDescriptor": "pane also reads target.buttonText when it describes a field; the add-on does not",
            "redactSensitiveText": "pane writes [REDACTED_TOKEN] / [REDACTED_SECRET] and decides a key is secret by name ENDING (SENSITIVE_KEY_SUFFIXES, 16 names); "
                                   "add-on writes [REDACTED] and decides by name CONTAINING one of six words (password, passwd, secret, token, apikey, api_key)",
            "SECRET_TEXT_RE": "pane only: the add-on has no whole-text secret check",
            "SENSITIVE_KEY_SUFFIXES": "pane only: the add-on tests six substrings inline instead",
            "isSensitiveKeyName": "pane only: the add-on tests six substrings inline instead",
        },
    ),
    "keys": (
        f"{PANE}/keys.ts",
        f"{EXT}/keys.ts",
        ["KeyDescriptor", "MODIFIER_NAMES", "MODIFIER_BITS"],
        {
            "ResolvedKeyPress": "pane adds keyName and codeName",
            "keyDescriptor": "pane also accepts KeyA / Digit1 / F1..F12 and says why a modifier or an unknown key is refused; add-on returns {key, code} for any longer name",
            "resolveKeyPress": "pane takes {key, modifiers[]} and returns names; add-on takes one 'ctrl+shift+k' string",
            "canonicalModifier": "pane only",
            "parseKeyCombo": "pane only",
            "isSubmissionKey": "pane only",
            "isPasteShortcut": "pane only",
            "isSpaceActivation": "pane only",
            "isNavigationKey": "pane only",
            "isEditingKey": "pane only",
            "isCopyShortcut": "pane only",
        },
    ),
}

# keys.ts KEY_ALIASES: every add-on alias must equal the pane's; the pane has these extra aliases today.
PANE_ONLY_ALIASES = {
    "insert", "numpadenter", "spacebar", "del", "ins", "pgup", "pgdn", "pgdown",
    "page up", "page down", "up arrow", "down arrow", "left arrow", "right arrow",
}

_DECL = r"^(?:export\s+)?(?:declare\s+)?(?:const|let|function|interface|type|class)\s+{name}\b"


class Missing(Exception):
    pass


def _clean(lines):
    """Drop blank lines, comment-only lines and indentation; so a reworded comment is not a drift."""
    out = []
    in_block = False
    for ln in lines:
        s = ln.strip()
        if in_block:
            in_block = "*/" not in s
            continue
        if s.startswith("/*"):
            in_block = "*/" not in s
            continue
        if not s or s.startswith("//"):
            continue
        out.append(s)
    return out


def _span(lines, name: str):
    """(first line index, last line index) of one top-level definition. Raises Missing when it is not there."""
    pat = re.compile(_DECL.format(name=re.escape(name)))
    for i, ln in enumerate(lines):
        if not pat.match(ln):
            continue
        # a function / interface / class ends at the first line that is just "}"; a const / type ends at the first line ending in ";"
        block = bool(re.match(r"^(?:export\s+)?(?:function|interface|class)\b", ln))
        for j in range(i, len(lines)):
            end = lines[j].rstrip()
            if (block and j > i and end == "}") or (not block and end.endswith(";")):
                return i, j
        raise Missing(f"{name}: no end found")
    raise Missing(name)


def extract(src: str, name: str) -> str:
    """The text of one top-level definition, normalised (no comments, no indentation, no `export`)."""
    lines = src.splitlines()
    i, j = _span(lines, name)
    return "\n".join(_clean([re.sub(r"^export\s+", "", lines[i])] + lines[i + 1 : j + 1]))


def alias_table(src: str) -> dict:
    """KEY_ALIASES as {alias: body}."""
    body = extract(src, "KEY_ALIASES").splitlines()
    table = {}
    for ln in body:
        m = re.match(r'^(?:"([^"]+)"|(\w+)):\s*(\{.*\}),$', ln)
        if m:
            table[m.group(1) or m.group(2)] = m.group(3)
    return table


def _read(root: Path, rel: str) -> str:
    return (root / rel).read_text(encoding="utf-8")


def compare(root: Path) -> list:
    """Every problem found under root: a shared definition that drifted or is missing, a stale or unexplained difference."""
    problems = []
    for label, (pane_rel, ext_rel, shared, expected) in PAIRS.items():
        pane, ext = _read(root, pane_rel), _read(root, ext_rel)
        for name in shared:
            try:
                a, b = extract(pane, name), extract(ext, name)
            except Missing as e:
                problems.append(f"{label}: {name} not found ({e})")
                continue
            if a != b:
                problems.append(f"{label}: {name} differs between pane and browser-ext")
        for name, why in expected.items():
            try:
                same = extract(pane, name) == extract(ext, name)
            except Missing:
                same = False  # missing on one side is a difference
            if same:
                problems.append(f"{label}: {name} is now identical; remove it from EXPECTED-different ({why})")
    pa, ea = alias_table(_read(root, f"{PANE}/keys.ts")), alias_table(_read(root, f"{EXT}/keys.ts"))
    for k, v in ea.items():
        if pa.get(k) != v:
            problems.append(f"keys: KEY_ALIASES[{k!r}] differs or is missing in pane")
    extra = set(pa) - set(ea)
    if extra != PANE_ONLY_ALIASES:
        problems.append(f"keys: pane-only KEY_ALIASES changed: now {sorted(extra)}, pinned {sorted(PANE_ONLY_ALIASES)}")
    return problems


def _copy_sources(dst: Path) -> None:
    for rel in [r for p in PAIRS.values() for r in p[:2]]:
        (dst / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / rel, dst / rel)


class MaskParity(unittest.TestCase):
    def test_pane_and_browser_ext_tables_are_equal(self):
        self.assertEqual(compare(ROOT), [])

    def test_extractor_reads_each_kind_of_definition(self):
        src = (
            "// c\nexport const A = /x/i;\n"
            "const B =\n  /y/;\n"
            "export function f(a: string): string {\n  // note\n  return a;\n}\n"
            "interface I {\n  k: string;\n}\n"
        )
        self.assertEqual(extract(src, "A"), "const A = /x/i;")
        self.assertEqual(extract(src, "B"), "const B =\n/y/;")
        self.assertEqual(extract(src, "f"), "function f(a: string): string {\nreturn a;\n}")
        self.assertEqual(extract(src, "I"), "interface I {\nk: string;\n}")
        with self.assertRaises(Missing):
            extract(src, "Nope")

    def test_every_shared_definition_is_checked_when_one_copy_is_edited(self):
        """One change in one copy of any shared definition must fail the check (proved on a temp copy)."""
        for label, (_, ext_rel, shared, _) in PAIRS.items():
            for name in shared:
                with self.subTest(label=label, name=name), tempfile.TemporaryDirectory() as d:
                    tmp = Path(d)
                    _copy_sources(tmp)
                    path = tmp / ext_rel
                    lines = path.read_text(encoding="utf-8").splitlines()
                    i, j = _span(lines, name)
                    if i == j:
                        lines[i] = lines[i][:-1] + " drift;"
                    else:
                        lines.insert(i + 1, "drift();")
                    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
                    self.assertIn(f"{label}: {name} differs between pane and browser-ext", compare(tmp))

    def test_one_regex_edit_in_one_copy_fails(self):
        """The card's case: drop `otp|` from the add-on's SENSITIVE_KEY only."""
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            _copy_sources(tmp)
            path = tmp / EXT / "netcapture.ts"
            text = path.read_text(encoding="utf-8")
            self.assertEqual(text.count("|bearer|otp|cvv|"), 1)
            path.write_text(text.replace("|bearer|otp|cvv|", "|bearer|cvv|"), encoding="utf-8")
            self.assertEqual(compare(tmp), ["netcapture: SENSITIVE_KEY differs between pane and browser-ext"])

    def test_a_missing_definition_fails_loudly(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            _copy_sources(tmp)
            path = tmp / EXT / "netcapture.ts"
            path.write_text(path.read_text(encoding="utf-8").replace("function maskHeaders(", "function maskHeadersRenamed("), encoding="utf-8")
            self.assertTrue(any("maskHeaders not found" in p for p in compare(tmp)))

    def test_a_listed_difference_that_became_equal_is_reported(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            _copy_sources(tmp)
            pane_lines = (tmp / PANE / "sensitive.ts").read_text(encoding="utf-8").splitlines()
            ext = tmp / EXT / "sensitive.ts"
            ext_lines = ext.read_text(encoding="utf-8").splitlines()

            def span(lines):
                start = next(i for i, ln in enumerate(lines) if ln.startswith("export function targetDescriptor"))
                return start, next(i for i in range(start, len(lines)) if lines[i] == "}")

            (ps, pe), (es, ee) = span(pane_lines), span(ext_lines)
            # give the add-on the pane's targetDescriptor: the two are equal, so the listing is stale
            ext.write_text("\n".join(ext_lines[:es] + pane_lines[ps : pe + 1] + ext_lines[ee + 1 :]) + "\n", encoding="utf-8")
            self.assertTrue(any("targetDescriptor is now identical" in p for p in compare(tmp)))


if __name__ == "__main__":
    result = unittest.main(exit=False, verbosity=1).result
    if result.wasSuccessful():
        print("mask parity ok")
    raise SystemExit(0 if result.wasSuccessful() else 1)
