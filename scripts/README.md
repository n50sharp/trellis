# Trellis Harness Scripts

## CI Gate
- `bash scripts/ci.sh` — Full gate: `gofmt`, `go vet`, `go test ./...`, `GOOS=windows go vet`, cross-builds of `trellisd` and `trellis-boot` (`linux/amd64`, `linux/arm64`, `windows/amd64`), core size ratchet, API compatibility check, `aux` workspace tests (`pnpm -r test`), and the T036 needle-after-compaction test.

## Spec-004 End-to-End Acceptance Suite (`scripts/e2e004.*`)
Runs all 9 acceptance scenarios of `specs/004-m1-agent-remembers/spec.md` end-to-end against real `trellis-boot` + `trellisd serve`, real OS agent accounts and sandboxes, real core vault + Cedar policy + egress proxy, real `trellis-aux` (`node.db` + `ledger.db`), real `trellis-agent` + `trellis` CLI, and a local fake Anthropic upstream (no network calls).

### Linux (root inside a clean Ubuntu 24.04 LXD container)
From the host (with LXD and `node` on `PATH`):
```bash
bash scripts/e2e004-lxd.sh
```
Or directly as `root` inside an Ubuntu 24.04 container:
```bash
bash scripts/e2e004.sh
```
Output is saved to `docs/e2e004-linux.txt` (override with `TRELLIS_E2E_OUT`).

### Windows 11 (LocalSystem via Task Scheduler, AV on)
From the Linux host (with `ryzen` SSH access and `windows/amd64` binaries built):
```bash
bash scripts/e2e004-win.sh
```
Or directly on Windows as LocalSystem / elevated Administrator:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\e2e004.ps1
```
Output is saved to `docs\e2e004-windows.txt` (override with `$env:TRELLIS_E2E_OUT`).

### Environment Overrides
- `TRELLIS_E2E_BIN_DIR`: directory containing prebuilt `trellisd` and `trellis-boot` (defaults to `bin/<os>-<arch>/`).
- `TRELLIS_E2E_AUX_DIR`: installed `aux` workspace directory (defaults to `auxiliary/`).
- `TRELLIS_E2E_OUT`: path to write captured run output.

### Cleanup Checks
On teardown, `scripts/e2e004/host.ts` verifies zero leftovers:
- Temporary root deleted (`/tmp/trellis-test-e4-*` or `C:\ProgramData\trellis-test-e4-*`)
- No `trellis-test-*` entries in hosts file (`/etc/hosts` or `%SystemRoot%\System32\drivers\etc\hosts`)
- No `trellis-a-e4*` OS users, sockets (`/run/trellis/core/agent-e4*.sock`), or pipes (`\\.\pipe\trellis-core-agent-e4*`)
- On Windows, scans both `C:\ProgramData\` and `C:\ProgramData\Trellis\` for any leftover `trellis-test*` directories.
