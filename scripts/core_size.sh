#!/usr/bin/env bash
# Core size ratchet (docs/spec/03-architecture.md section 4.3, E15-S03).
# Counts first-party non-test, non-generated Go lines for trellisd and trellis-boot,
# enforces budgets from scripts/core_size_budget.json, and reports linux/amd64 and
# windows/amd64 binary sizes (warning above 80 MB).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUDGET_FILE="${CORE_SIZE_BUDGET_FILE:-${ROOT}/scripts/core_size_budget.json}"

if [[ ! -f "${BUDGET_FILE}" ]]; then
  echo "core_size: budget file not found: ${BUDGET_FILE}" >&2
  exit 1
fi

python3 - "${ROOT}" "${BUDGET_FILE}" <<'PY'
import json
import re
import sys
from pathlib import Path

root = Path(sys.argv[1])
budget_path = Path(sys.argv[2])
core_dir = root / "core"

budgets = json.loads(budget_path.read_text(encoding="utf-8"))
trellisd_budget = int(budgets["trellisd"])
boot_budget = int(budgets["trellis_boot"])

generated_re = re.compile(r"^// Code generated .* DO NOT EDIT\.$")

trellisd_lines = 0
boot_lines = 0

for go_file in sorted(core_dir.rglob("*.go")):
    rel = go_file.relative_to(core_dir)
    parts = rel.parts
    name = go_file.name

    if name.endswith("_test.go"):
        continue
    if "spikes" in parts or "testdata" in parts or "vendor" in parts:
        continue

    raw_lines = go_file.read_text(encoding="utf-8").splitlines()
    # Standard Go generated-file marker (https://go.dev/s/generatedcode).
    if any(generated_re.match(line) for line in raw_lines[:20]):
        continue

    line_count = len(raw_lines)
    if (len(parts) >= 2 and parts[0] == "cmd" and parts[1] == "trellis-boot") or (
        len(parts) >= 2 and parts[0] == "internal" and parts[1] == "boot"
    ):
        boot_lines += line_count
    else:
        trellisd_lines += line_count

print(f"core_size: trellisd={trellisd_lines} lines (budget {trellisd_budget})")
print(f"core_size: trellis-boot={boot_lines} lines (budget {boot_budget})")

failed = False
if trellisd_lines > trellisd_budget:
    print(
        f"core_size: FAIL: trellisd has {trellisd_lines} first-party Go lines, "
        f"exceeding budget of {trellisd_budget} by {trellisd_lines - trellisd_budget} lines",
        file=sys.stderr,
    )
    failed = True

if boot_lines > boot_budget:
    print(
        f"core_size: FAIL: trellis-boot has {boot_lines} first-party Go lines, "
        f"exceeding budget of {boot_budget} by {boot_lines - boot_budget} lines",
        file=sys.stderr,
    )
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
    CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o "${linux_dir}/" ./cmd/trellisd ./cmd/trellis-boot
    CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -o "${win_dir}/" ./cmd/trellisd ./cmd/trellis-boot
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
