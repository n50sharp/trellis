#!/usr/bin/env python3
"""Unit tests for scripts/api_compat.py (E15-S05 additive-only core API compatibility)."""

import json
import subprocess
import sys
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
API_COMPAT_SCRIPT = SCRIPTS_DIR / "api_compat.py"

sys.path.insert(0, str(SCRIPTS_DIR))
import api_compat  # noqa: E402


def sample_schema() -> dict:
    return {
        "schema_version": 1,
        "api_version": "core.v1",
        "methods": {
            "core.hello": {
                "implemented": True,
                "permissions": ["X", "G", "P", "A"],
                "params_type": "HelloParams",
                "result_type": "HelloResult",
                "params": {
                    "api": "[]string",
                    "client_version": "string",
                },
                "result": {
                    "api_versions": "[]string",
                    "core_version": "string",
                    "node_id": "string",
                    "principal": "string",
                    "role": "string",
                },
            },
            "health.ping": {
                "implemented": True,
                "permissions": ["X", "G"],
                "params_type": "PingParams",
                "result_type": "PingResult",
                "params": {
                    "loop_seq": "int64",
                    "status": "string",
                },
                "result": {
                    "ok": "bool",
                },
            },
            "escalate": {
                "implemented": False,
                "permissions": ["G"],
                "params_type": "",
                "result_type": "",
                "params": {},
                "result": {},
            },
        },
        "types": {
            "HelloParams": {
                "api": "[]string",
                "client_version": "string",
            },
            "HelloResult": {
                "api_versions": "[]string",
                "core_version": "string",
                "node_id": "string",
                "principal": "string",
                "role": "string",
            },
        },
    }


class ApiCompatTests(unittest.TestCase):
    def test_identical_schemas_pass(self):
        base = sample_schema()
        curr = deepcopy(base)
        errors = api_compat.check_compatibility(base, curr)
        self.assertEqual(errors, [])

    def test_added_method_passes(self):
        base = sample_schema()
        curr = deepcopy(base)
        curr["methods"]["health.detail"] = {
            "implemented": True,
            "permissions": ["X", "A"],
            "params_type": "DetailParams",
            "result_type": "DetailResult",
            "params": {"verbose": "bool"},
            "result": {"uptime_s": "int64"},
        }
        errors = api_compat.check_compatibility(base, curr)
        self.assertEqual(errors, [])

    def test_removed_method_fails(self):
        base = sample_schema()
        curr = deepcopy(base)
        del curr["methods"]["health.ping"]
        errors = api_compat.check_compatibility(base, curr)
        self.assertTrue(any("health.ping" in e and "removed" in e.lower() for e in errors), errors)

    def test_added_param_passes(self):
        base = sample_schema()
        curr = deepcopy(base)
        curr["methods"]["health.ping"]["params"]["note"] = "string"
        errors = api_compat.check_compatibility(base, curr)
        self.assertEqual(errors, [])

    def test_removed_param_fails(self):
        base = sample_schema()
        curr = deepcopy(base)
        del curr["methods"]["health.ping"]["params"]["loop_seq"]
        errors = api_compat.check_compatibility(base, curr)
        self.assertTrue(any("loop_seq" in e and "health.ping" in e for e in errors), errors)

    def test_changed_param_type_fails(self):
        base = sample_schema()
        curr = deepcopy(base)
        curr["methods"]["health.ping"]["params"]["loop_seq"] = "string"
        errors = api_compat.check_compatibility(base, curr)
        self.assertTrue(any("loop_seq" in e and "type" in e.lower() for e in errors), errors)

    def test_changed_params_type_name_fails(self):
        base = sample_schema()
        curr = deepcopy(base)
        curr["methods"]["health.ping"]["params_type"] = "PingV2Params"
        errors = api_compat.check_compatibility(base, curr)
        self.assertTrue(any("params_type" in e and "health.ping" in e for e in errors), errors)

    def test_changed_result_type_name_fails(self):
        base = sample_schema()
        curr = deepcopy(base)
        curr["methods"]["health.ping"]["result_type"] = "PingV2Result"
        errors = api_compat.check_compatibility(base, curr)
        self.assertTrue(any("result_type" in e and "health.ping" in e for e in errors), errors)

    def test_changed_permission_fails(self):
        base = sample_schema()
        curr = deepcopy(base)
        curr["methods"]["health.ping"]["permissions"] = ["X"]
        errors = api_compat.check_compatibility(base, curr)
        self.assertTrue(any("permission" in e.lower() and "health.ping" in e for e in errors), errors)

    def test_permission_order_change_passes(self):
        base = sample_schema()
        curr = deepcopy(base)
        curr["methods"]["health.ping"]["permissions"] = ["G", "X"]
        errors = api_compat.check_compatibility(base, curr)
        self.assertEqual(errors, [])

    def test_implementing_previously_unimplemented_method_passes(self):
        base = sample_schema()
        curr = deepcopy(base)
        curr["methods"]["escalate"]["implemented"] = True
        curr["methods"]["escalate"]["params_type"] = "EscalateParams"
        curr["methods"]["escalate"]["result_type"] = "EscalateResult"
        curr["methods"]["escalate"]["params"] = {"op": "string"}
        curr["methods"]["escalate"]["result"] = {"escalation_id": "string"}
        errors = api_compat.check_compatibility(base, curr)
        self.assertEqual(errors, [])

    def test_cli_fixture_removed_method_fails_and_added_method_passes(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            curr_path = tmp_dir / "current.json"
            curr_path.write_text(json.dumps(sample_schema()), encoding="utf-8")

            # Fixture baseline with an extra method (so current looks like it removed a method) -> must FAIL.
            removed_base = sample_schema()
            removed_base["methods"]["legacy.call"] = {
                "implemented": True,
                "permissions": ["X"],
                "params_type": "LegacyParams",
                "result_type": "LegacyResult",
                "params": {},
                "result": {},
            }
            removed_base_path = tmp_dir / "removed_base.json"
            removed_base_path.write_text(json.dumps(removed_base), encoding="utf-8")

            res_fail = subprocess.run(
                [sys.executable, str(API_COMPAT_SCRIPT), "--baseline", str(removed_base_path), "--current", str(curr_path)],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(res_fail.returncode, 0, res_fail.stdout + res_fail.stderr)
            self.assertIn("legacy.call", res_fail.stdout + res_fail.stderr)

            # Fixture with an added method in current relative to baseline -> must PASS.
            added_curr = sample_schema()
            added_curr["methods"]["new.method"] = {
                "implemented": True,
                "permissions": ["X"],
                "params_type": "NewParams",
                "result_type": "NewResult",
                "params": {"id": "string"},
                "result": {"ok": "bool"},
            }
            added_curr_path = tmp_dir / "added_curr.json"
            added_curr_path.write_text(json.dumps(added_curr), encoding="utf-8")

            res_pass = subprocess.run(
                [sys.executable, str(API_COMPAT_SCRIPT), "--baseline", str(curr_path), "--current", str(added_curr_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res_pass.returncode, 0, res_pass.stdout + res_pass.stderr)


if __name__ == "__main__":
    unittest.main()
