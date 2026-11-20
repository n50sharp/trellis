# Spike W2: Fixed-Path `trellisd.exe` Self-Replace and LKG Restore on Windows

| Field | Value |
|---|---|
| Spike | W2 (`docs/spec/03-architecture.md` §14, §12 ADR-006, §5.1 K0) |
| Gates | E25-S01, E24-S03 (`docs/spec/01-prd.md`), `T017` (`core/cmd/trellis-boot`) |
| Code & Tests | `core/spikes/w2-selfreplace/spike.go`, `core/spikes/w2-selfreplace/main_windows.go`, `core/spikes/w2-selfreplace/main_stub.go`, `core/spikes/w2-selfreplace/spike_test.go`, `core/spikes/w2-selfreplace/spike_privileged_windows_test.go` |
| Status | **Result: PASS** on Ryzen with Bitdefender + Trend Micro active (Defender passive); Defender-only run still open |

---

## 1. Question & Pass Condition

From `docs/spec/03-architecture.md` §12 (ADR-006) and §14 (Spike W2):

- **Question:** On Windows 11 with Microsoft Defender real-time protection enabled, can `trellis-boot` safely replace a **running** `trellisd.exe` at a fixed path by renaming it to `trellisd.lkg`, copying `trellisd.next` to `trellisd.exe`, restarting it, and restoring `trellisd.lkg` to `trellisd.exe` after 3 failed starts — and what transient `ERROR_ACCESS_DENIED` (os error 5) / `ERROR_SHARING_VIOLATION` (os error 32) retries and timings occur?
- **Pass condition:** All steps succeed within bounded retry limits, `v2` heartbeats after swap, 3 failed starts of a bad `next` trigger LKG restore, the previous working version heartbeats again after restore, and all temporary artifacts under `C:\ProgramData\trellis-test-w2` are cleaned up.

---

## 2. Method

`core/spikes/w2-selfreplace` builds a standalone Windows binary (`main_windows.go`, stubbed for `!windows` in `main_stub.go`) that runs inside an isolated temp directory `C:\ProgramData\trellis-test-w2\run-*` and executes the full ADR-006 lifecycle:

1. **Initial stage & run (`v1`):**
   - Copies its own executable to `trellisd.exe`.
   - Starts `trellisd.exe serve-fake -heartbeat heartbeat.json -interval 500ms`.
   - Waits until `heartbeat.json` records `seq >= 2` with `InitialVersion`.
2. **ADR-006 live swap (`v1` → `v2`):**
   - Stages the `-next` binary (compiled with a distinct `-ldflags "-X main.Version=..."`) as `trellisd.next`.
   - While `trellisd.exe` (`v1`) is **still running**, calls `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING)` to rename `trellisd.exe` → `trellisd.lkg`.
   - Still while the `v1` process is running (now backed by `trellisd.lkg`), copies `trellisd.next` → `trellisd.exe` (`Sync` + `Close`) and removes `trellisd.next`.
   - Stops the `v1` process (closes stdin pipe, falls back to `Kill`, awaits `Wait` so the OS image handle is released) and starts the new `trellisd.exe` (`serve-fake`).
   - Verifies `heartbeat.json` advances (`seq >= 2`) with `NextVersion` (`v2`) and the new PID.
3. **Bad update & LKG restore (`v2` → `bad` → `v2`):**
   - Stages a bad `trellisd.next` and swaps running `trellisd.exe` (`v2`) → `trellisd.lkg` (overwriting `v1` LKG while `v2` is running) and `trellisd.next` → `trellisd.exe`.
   - Stops `v2` and launches `trellisd.exe` 3 times in `fail-fast` mode (exits `1` immediately), observing 3 failed starts.
   - Copies `trellisd.lkg` (`v2`) → `trellisd.exe`, starts `trellisd.exe` in `serve-fake` mode, and verifies `v2` heartbeats again.
4. **Telemetry & cleanup:**
   - Every file rename, copy, remove, and process launch uses bounded exponential backoff (25 ms initial, 500 ms max, 10 s cap) on Windows `ERROR_ACCESS_DENIED` (5), `ERROR_SHARING_VIOLATION` (32), and `ERROR_LOCK_VIOLATION` (33).
   - Emits a structured JSON report with per-step `duration_ms`, `retries`, `access_denied_count`, `sharing_violation_count`, and `retry_events`.
   - Cleans up `C:\ProgramData\trellis-test-w2\run-*` (and removes `C:\ProgramData\trellis-test-w2` if empty).

---

## 3. How to Run on Windows 11 (Defender On)

### Option A: Privileged Go Test (builds `v1` and `v2` automatically)

```powershell
cd core
go test -v -tags privileged ./spikes/w2-selfreplace
```

### Option B: Standalone Binaries

```powershell
cd core
go build -ldflags "-X main.Version=v1.0.0-w2" -o ..\bin\w2-v1.exe ./spikes/w2-selfreplace
go build -ldflags "-X main.Version=v2.0.0-w2" -o ..\bin\w2-v2.exe ./spikes/w2-selfreplace
..\bin\w2-v1.exe -next ..\bin\w2-v2.exe
```

---

## 4. Result

- Host: Ryzen (`ngom-ryzen5800x`), Windows, run over ssh as an elevated Administrator. Built on Linux from commit 885347c (`-X main.Version=v1|v2`, bad build `-X main.FailFast=true`), cross-compiled with `CGO_ENABLED=0`.
- Antivirus active during the run: **Bitdefender Antivirus and Trend Micro Maximum Security** (SecurityCenter2 state 266240 = on). Windows Defender was in passive mode (`AMRunningMode: Not running`) because a third-party AV owns real-time protection, so this run proves the swap under Bitdefender and Trend Micro, **not** under Defender alone.
- Two runs, both `passed: true`, 16/16 steps, 0 retries, 0 access-denied, 0 sharing violations, cleanup ok:
  - v1 running -> rename running `trellisd.exe` to `trellisd.lkg` (0-1 ms) -> copy `trellisd.next` to `trellisd.exe` (about 50 ms) -> v2 heartbeats.
  - bad next swapped in -> 3 failed starts seen (about 210 ms) -> `trellisd.lkg` restored (about 55 ms) -> the restored build heartbeats again.
  - Whole sequence about 2.8 s.
- Conclusion: ADR-006 "rename the running file, then copy" works at a fixed path on Windows with Bitdefender and Trend Micro on. T017's Windows swap may use it as designed. Still open: a run on a host where Defender itself is the active AV (no such host yet).
- AV rules keyed to trellisd.exe surviving the swap: not tested (no per-exe AV rule set on Ryzen).
