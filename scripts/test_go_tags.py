#!/usr/bin/env python3
"""Unit tests for scripts/go-tags.sh and its use by every build/test script (T073, spec 006 scenario 8).

Every trellisd build and e2e test binary must carry ts_omit_peerapiserver so tsnet does not start
Tailscale's PeerAPI server (a random tailnet listener on every minion)."""

import re
import shutil
import subprocess
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
GO_TAGS_SH = SCRIPTS_DIR / "go-tags.sh"
GO_TAGS_PS1 = SCRIPTS_DIR / "go-tags.ps1"

# A go build / go test / go vet invocation (not go env, go version, ...).
GO_CMD = re.compile(r"\bgo (build|test|vet)\b")


def go_tags(*extra):
    res = subprocess.run(["bash", str(GO_TAGS_SH), *extra], capture_output=True, text=True, check=True)
    return res.stdout.strip()


class GoTagsScriptTests(unittest.TestCase):
    def test_default_tags_include_peerapi_omit(self):
        self.assertEqual(go_tags(), "ts_omit_peerapiserver")

    def test_extra_tags_are_combined_not_replaced(self):
        self.assertEqual(go_tags("e2e", "privileged"), "ts_omit_peerapiserver,e2e,privileged")
        self.assertEqual(go_tags("e2e privileged"), "ts_omit_peerapiserver,e2e,privileged")
        self.assertEqual(go_tags("e2e,privileged", "e2e"), "ts_omit_peerapiserver,e2e,privileged")

    @unittest.skipUnless(shutil.which("pwsh"), "pwsh not installed")
    def test_powershell_twin_agrees(self):
        for extra in ([], ["e2e", "privileged"]):
            res = subprocess.run(
                ["pwsh", "-NoProfile", "-File", str(GO_TAGS_PS1), *extra],
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(res.stdout.strip(), go_tags(*extra))


class ScriptsUseGoTagsTests(unittest.TestCase):
    def build_scripts(self):
        paths = sorted(SCRIPTS_DIR.glob("*.sh")) + sorted(SCRIPTS_DIR.glob("*.ps1"))
        pkg = REPO_ROOT / "packaging"
        if pkg.is_dir():
            paths += sorted(p for p in pkg.rglob("*") if p.suffix in (".sh", ".ps1"))
        return [p for p in paths if p.name not in ("go-tags.sh", "go-tags.ps1")]

    def test_every_go_build_or_test_carries_the_shared_tags(self):
        offenders = []
        for path in self.build_scripts():
            for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                code = line.strip()
                if code.startswith("#") or not GO_CMD.search(code):
                    continue
                # The tag list must come from go-tags.sh / go-tags.ps1, never a hand-written list.
                if not re.search(r"-tags (\"\$\{\w+\}\"|\$\{\w+\}|\$\w+)", code):
                    offenders.append(f"{path.relative_to(REPO_ROOT)}:{n}: {code}")
        self.assertEqual(offenders, [], "go build/test/vet lines without the shared tags:\n" + "\n".join(offenders))

    def test_tag_variables_come_from_go_tags(self):
        for path in self.build_scripts():
            text = path.read_text(encoding="utf-8")
            if not any(GO_CMD.search(l) and not l.strip().startswith("#") for l in text.splitlines()):
                continue
            with self.subTest(script=path.name):
                self.assertIn("go-tags.", text)
                self.assertNotIn("-tags 'e2e privileged'", text)
                self.assertNotRegex(text, r"-tags privileged\b")


if __name__ == "__main__":
    unittest.main()
