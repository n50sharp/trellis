#!/usr/bin/env bash
# Core size ratchet (docs/spec/03-architecture.md section 4.3, E15-S03).
# Counts first-party non-test, non-generated Go lines compiled into trellisd and
# trellis-boot for each target OS (linux, windows),
# enforces budgets from scripts/core_size_budget.json, and reports linux/amd64 and
# windows/amd64 binary sizes (warning above 80 MB).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GO_TAGS="$(bash "${ROOT}/scripts/go-tags.sh")"
BUDGET_FILE="${CORE_SIZE_BUDGET_FILE:-${ROOT}/scripts/core_size_budget.json}"

if [[ ! -f "${BUDGET_FILE}" ]]; then
  echo "core_size: budget file not found: ${BUDGET_FILE}" >&2
  exit 1
fi

python3 - "${ROOT}" "${BUDGET_FILE}" <<'PY'
# Owner decision 2026-11-20 (architecture 4.3 rule 4): count first-party files that
# build for each target OS (all core packages, wired in yet or not), and take the
# larger OS figure, since a shipped binary holds only one OS's code. Budgets ratchet up only by explicit owner-approved raises and
# can never pass the ceiling.
import json
import os
import re
import subprocess
import sys
from pathlib import Path

root = Path(sys.argv[1])
budget_path = Path(sys.argv[2])
core_dir = root / "core"

budgets = json.loads(budget_path.read_text(encoding="utf-8"))
trellisd_budget = int(budgets["trellisd"])
boot_budget = int(budgets["trellis_boot"])
ceiling = int(budgets.get("trellisd_ceiling", 40000))

generated_re = re.compile(r"^// Code generated .* DO NOT EDIT\.$")
FMT = '{{$d := .Dir}}{{range .GoFiles}}{{$d}}/{{.}}\n{{end}}'


def os_lines(goos: str) -> dict:
    """First-party non-test, non-generated lines that build for goos, split by binary."""
    env = dict(os.environ, GOOS=goos, GOARCH="amd64", CGO_ENABLED="0")
    out = subprocess.run(["go", "list", "-e", "-f", FMT, "./..."], cwd=core_dir, env=env,
                         capture_output=True, text=True, check=True).stdout
    totals = {"trellisd": 0, "trellis-boot": 0}
    for f in sorted(set(x for x in out.splitlines() if x.endswith(".go"))):
        parts = Path(f).relative_to(core_dir).parts
        if "spikes" in parts or "testdata" in parts or "vendor" in parts:
            continue
        lines = Path(f).read_text(encoding="utf-8").splitlines()
        if any(generated_re.match(line) for line in lines[:20]):
            continue
        boot = parts[:2] in (("cmd", "trellis-boot"), ("internal", "boot"))
        totals["trellis-boot" if boot else "trellisd"] += len(lines)
    return totals


failed = False
if trellisd_budget > ceiling:
    print(f"core_size: FAIL: trellisd budget {trellisd_budget} is above the ceiling {ceiling}", file=sys.stderr)
    failed = True
per_os = {goos: os_lines(goos) for goos in ("linux", "windows")}
for label, budget in (("trellisd", trellisd_budget), ("trellis-boot", boot_budget)):
    counts = {goos: per_os[goos][label] for goos in per_os}
    worst = max(counts.values())
    extra = f", ceiling {ceiling}" if label == "trellisd" else ""
    print(f"core_size: {label}={worst} lines (linux {counts['linux']}, windows {counts['windows']}; budget {budget}{extra})")
    if worst > budget:
        print(f"core_size: FAIL: {label} has {worst} first-party Go lines in a shipped binary, "
              f"exceeding budget of {budget} by {worst - budget} lines", file=sys.stderr)
        failed = True

if failed:
    sys.exit(1)
PY

if [[ "${CORE_SIZE_SKIP_BINARY_CHECK:-0}" == "1" ]]; then
  exit 0
fi

warn_bytes=$((80 * 1024 * 1024))
tmp_bin_dir=""
cleanup() {
  if [[ -n "${tmp_bin_dir}" && -d "${tmp_bin_dir}" ]]; then
    rm -rf "${tmp_bin_dir}"
  fi
}
trap cleanup EXIT

use_existing=0
if [[ "${CORE_SIZE_USE_EXISTING_BIN:-0}" == "1" ]] \
  && [[ -f "${ROOT}/bin/linux-amd64/trellisd" ]] \
  && [[ -f "${ROOT}/bin/linux-amd64/trellis-boot" ]] \
  && [[ -f "${ROOT}/bin/windows-amd64/trellisd.exe" ]] \
  && [[ -f "${ROOT}/bin/windows-amd64/trellis-boot.exe" ]]; then
  use_existing=1
fi

if [[ "${use_existing}" == "1" ]]; then
  linux_dir="${ROOT}/bin/linux-amd64"
  win_dir="${ROOT}/bin/windows-amd64"
else
  tmp_bin_dir="$(mktemp -d)"
  linux_dir="${tmp_bin_dir}/linux-amd64"
  win_dir="${tmp_bin_dir}/windows-amd64"
  mkdir -p "${linux_dir}" "${win_dir}"
  (
    cd "${ROOT}/core"
    CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -tags "${GO_TAGS}" -o "${linux_dir}/" ./cmd/trellisd ./cmd/trellis-boot
    CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -tags "${GO_TAGS}" -o "${win_dir}/" ./cmd/trellisd ./cmd/trellis-boot
  )
fi

report_bin() {
  local label="$1"
  local path="$2"
  local size_bytes
  size_bytes="$(wc -c < "${path}" | tr -d '[:space:]')"
  local size_mib
  size_mib="$(awk -v b="${size_bytes}" 'BEGIN { printf "%.2f", b / (1024 * 1024) }')"
  echo "core_size: binary ${label}=${size_mib} MiB (${size_bytes} bytes)"
  if (( size_bytes > warn_bytes )); then
    echo "core_size: WARNING: ${label} binary (${size_mib} MiB) exceeds 80 MiB target" >&2
  fi
}

report_bin "linux/amd64 trellisd" "${linux_dir}/trellisd"
report_bin "linux/amd64 trellis-boot" "${linux_dir}/trellis-boot"
report_bin "windows/amd64 trellisd.exe" "${win_dir}/trellisd.exe"
report_bin "windows/amd64 trellis-boot.exe" "${win_dir}/trellis-boot.exe"
