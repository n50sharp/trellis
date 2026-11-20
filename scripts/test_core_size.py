#!/usr/bin/env python3
"""Unit tests for scripts/core_size.sh (E15-S03 core size ratchet)."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
CORE_SIZE_SCRIPT = SCRIPTS_DIR / "core_size.sh"


class CoreSizeTests(unittest.TestCase):
    def test_over_budget_fails_with_clear_message(self):
        with tempfile.TemporaryDirectory() as tmp:
            budget_path = Path(tmp) / "budget.json"
            budget_path.write_text(json.dumps({"trellisd": 10, "trellis_boot": 600}), encoding="utf-8")

            env = os.environ.copy()
            env["CORE_SIZE_BUDGET_FILE"] = str(budget_path)
            env["CORE_SIZE_SKIP_BINARY_CHECK"] = "1"

            res = subprocess.run(
                ["bash", str(CORE_SIZE_SCRIPT)],
                capture_output=True,
                text=True,
                env=env,
            )
            self.assertNotEqual(res.returncode, 0, res.stdout + res.stderr)
            combined = res.stdout + res.stderr
            self.assertIn("trellisd", combined)
            self.assertIn("budget", combined.lower())

    def test_boot_over_budget_fails_with_clear_message(self):
        with tempfile.TemporaryDirectory() as tmp:
            budget_path = Path(tmp) / "budget.json"
            budget_path.write_text(json.dumps({"trellisd": 15000, "trellis_boot": 1}), encoding="utf-8")

            env = os.environ.copy()
            env["CORE_SIZE_BUDGET_FILE"] = str(budget_path)
            env["CORE_SIZE_SKIP_BINARY_CHECK"] = "1"

            res = subprocess.run(
                ["bash", str(CORE_SIZE_SCRIPT)],
                capture_output=True,
                text=True,
                env=env,
            )
            self.assertNotEqual(res.returncode, 0, res.stdout + res.stderr)
            combined = res.stdout + res.stderr
            self.assertIn("trellis-boot", combined)
            self.assertIn("budget", combined.lower())

    def test_under_budget_prints_both_counts_and_passes(self):
        env = os.environ.copy()
        env["CORE_SIZE_SKIP_BINARY_CHECK"] = "1"
        res = subprocess.run(
            ["bash", str(CORE_SIZE_SCRIPT)],
            capture_output=True,
            text=True,
            env=env,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn("trellisd", res.stdout)
        self.assertIn("trellis-boot", res.stdout)


if __name__ == "__main__":
    unittest.main()
