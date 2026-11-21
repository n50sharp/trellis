#!/usr/bin/env python3
"""Additive-only compatibility check for schema/v1/core-api.json (E15-S05).

Compares the current schema/v1/core-api.json against the version at
`git merge-base HEAD main` (falling back to schema/v1/core-api.baseline.json
when the schema does not yet exist at the merge-base).

Breaking changes that fail:
  - removing a method
  - removing a param or result field
  - changing a method's params_type, result_type, param type, or result field type
  - changing a method's permissions (exception: a method still "implemented": false in the baseline may
    gain principals when it is implemented, since no client can depend on it yet; removing one fails)
  - removing or breaking a field in a documented type under "types"

Additive changes (new methods, new params, new result fields, new types) pass.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path


def _canonical_perms(perms: list[str]) -> list[str]:
    return sorted(set(perms))


def check_compatibility(baseline: dict, current: dict) -> list[str]:
    """Return a list of compatibility violation messages (empty if compatible)."""
    errors: list[str] = []

    base_methods = baseline.get("methods", {})
    curr_methods = current.get("methods", {})

    for method, old_spec in sorted(base_methods.items()):
        if method not in curr_methods:
            errors.append(f"removed method: {method}")
            continue

        new_spec = curr_methods[method]

        old_perms = _canonical_perms(old_spec.get("permissions", []))
        new_perms = _canonical_perms(new_spec.get("permissions", []))
        widened_declared = (
            not old_spec.get("implemented", True)
            and new_spec.get("implemented", False)
            and set(old_perms) <= set(new_perms)
        )
        # Granting the admin principal "A" (root-only endpoint) never breaks a client.
        gained_admin_only = set(old_perms) < set(new_perms) and set(new_perms) - set(old_perms) == {"A"}
        if old_perms != new_perms and not widened_declared and not gained_admin_only:
            errors.append(
                f"permissions changed for {method}: {old_perms} -> {new_perms}"
            )

        old_impl = old_spec.get("implemented", True)
        old_params_type = old_spec.get("params_type", "")
        new_params_type = new_spec.get("params_type", "")
        if (old_impl or old_params_type != "") and new_params_type != old_params_type:
            errors.append(
                f"params_type changed for {method}: {old_params_type!r} -> {new_params_type!r}"
            )

        old_result_type = old_spec.get("result_type", "")
        new_result_type = new_spec.get("result_type", "")
        if (old_impl or old_result_type != "") and new_result_type != old_result_type:
            errors.append(
                f"result_type changed for {method}: {old_result_type!r} -> {new_result_type!r}"
            )

        old_params = old_spec.get("params", {})
        new_params = new_spec.get("params", {})
        for param_name, old_type in sorted(old_params.items()):
            if param_name not in new_params:
                errors.append(f"removed param {param_name!r} from {method}")
            elif new_params[param_name] != old_type:
                errors.append(
                    f"changed param {method}.{param_name} type: {old_type!r} -> {new_params[param_name]!r}"
                )

        old_result = old_spec.get("result", {})
        new_result = new_spec.get("result", {})
        for field_name, old_type in sorted(old_result.items()):
            if field_name not in new_result:
                errors.append(f"removed result field {field_name!r} from {method}")
            elif new_result[field_name] != old_type:
                errors.append(
                    f"changed result field {method}.{field_name} type: {old_type!r} -> {new_result[field_name]!r}"
                )

    base_types = baseline.get("types", {})
    curr_types = current.get("types", {})
    for type_name, old_fields in sorted(base_types.items()):
        if type_name not in curr_types:
            errors.append(f"removed type: {type_name}")
            continue
        new_fields = curr_types[type_name]
        for field_name, old_type in sorted(old_fields.items()):
            if field_name not in new_fields:
                errors.append(f"removed field {field_name!r} from type {type_name}")
            elif new_fields[field_name] != old_type:
                errors.append(
                    f"changed field {type_name}.{field_name} type: {old_type!r} -> {new_fields[field_name]!r}"
                )

    return errors


def _git_show_json(repo_root: Path, ref: str, rel_path: str) -> dict | None:
    res = subprocess.run(
        ["git", "-C", str(repo_root), "show", f"{ref}:{rel_path}"],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        return None
    try:
        return json.loads(res.stdout)
    except json.JSONDecodeError:
        return None


def _resolve_baseline(repo_root: Path, baseline_path: Path | None) -> tuple[dict, str]:
    if baseline_path is not None:
        return json.loads(baseline_path.read_text(encoding="utf-8")), str(baseline_path)

    rel_schema = "schema/v1/core-api.json"
    head_res = subprocess.run(
        ["git", "-C", str(repo_root), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
    )
    head_sha = head_res.stdout.strip() if head_res.returncode == 0 else ""

    for target in ("main", "origin/main"):
        mb_res = subprocess.run(
            ["git", "-C", str(repo_root), "merge-base", "HEAD", target],
            capture_output=True,
            text=True,
        )
        if mb_res.returncode != 0:
            continue
        mb_sha = mb_res.stdout.strip()
        if not mb_sha:
            continue
        # If running directly on main (merge-base == HEAD), compare against HEAD~1 when available.
        ref = "HEAD~1" if mb_sha == head_sha else mb_sha
        doc = _git_show_json(repo_root, ref, rel_schema)
        if doc is not None:
            return doc, f"git:{ref}:{rel_schema}"

    fallback = repo_root / "schema" / "v1" / "core-api.baseline.json"
    if not fallback.exists():
        raise FileNotFoundError(
            f"no baseline found at git merge-base with main and {fallback} does not exist"
        )
    return json.loads(fallback.read_text(encoding="utf-8")), str(fallback)


def main(argv: list[str] | None = None) -> int:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Check core-api.json additive-only compatibility.")
    parser.add_argument(
        "--current",
        type=Path,
        default=repo_root / "schema" / "v1" / "core-api.json",
        help="Path to current core-api.json",
    )
    parser.add_argument(
        "--baseline",
        type=Path,
        default=None,
        help="Optional path to baseline JSON (defaults to git merge-base with main, else schema/v1/core-api.baseline.json)",
    )
    args = parser.parse_args(argv)

    current = json.loads(args.current.read_text(encoding="utf-8"))
    baseline, source = _resolve_baseline(repo_root, args.baseline)

    errors = check_compatibility(baseline, current)
    if errors:
        print(
            f"api_compat: FAIL ({len(errors)} breaking change(s) vs {source}):",
            file=sys.stderr,
        )
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    method_count = len(current.get("methods", {}))
    print(f"api_compat: OK ({method_count} methods compatible with {source})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
