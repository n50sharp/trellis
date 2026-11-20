# Spike L1: Core Binary Size and Resident Memory Footprint

| Field | Value |
|---|---|
| Spike | L1 (`docs/spec/03-architecture.md` §3.5, §14) |
| Gates | E15-S03 (`docs/spec/01-prd.md`), architecture §3.5 footprint targets |
| Code & Tests | `spikes/l1-footprint/probe/main.go`, `spikes/l1-footprint/probe/rss_linux.go`, `spikes/l1-footprint/probe/rss_windows.go`, `spikes/l1-footprint/node-idle.mjs`, `spikes/l1-footprint/report.go`, `spikes/l1-footprint/report_test.go`, `spikes/l1-footprint/measure.sh`, `spikes/l1-footprint/measure.ps1` |

---

## 1. Method

Spike L1 measures whether `trellisd` and one idle Node.js agent process fit the architecture §3.5 footprint targets before more of the core is built:

- **Core binary (`trellisd`):** at most `80 MiB` (`83,886,080` bytes) with `tailscale.com/tsnet`, `github.com/nats-io/nats-server/v2` (JetStream), `github.com/cedar-policy/cedar-go` (`v1.9.3`), and `modernc.org/sqlite` (`v1.62.0`) linked (`CGO_ENABLED=0`).
- **Core resident memory:** at most `150 MiB` (`157,286,400` bytes).
- **Idle agent process (Node):** at most `120 MiB` (`125,829,120` bytes).

The Go probe (`spikes/l1-footprint/probe`) runs inside its own Go module (`spikes/l1-footprint/go.mod`) so `core/go.mod` remains untouched:

1. Opens a temporary SQLite database in WAL mode, creates one table, inserts 10,000 rows in a transaction, and verifies the row count.
2. Parses and evaluates one Cedar policy using `cedar-go`.
3. Starts an embedded NATS server on `127.0.0.1` (random port) with JetStream enabled in a temporary directory.
4. Constructs a `tsnet.Server` without starting it (no network calls) and retains it across a non-constant runtime path so the Go linker cannot dead-code-eliminate `tsnet`.
5. Idles for 15 s, then emits one JSON line `{"os","arch","binary_bytes","rss_bytes_idle","peak_rss_bytes","go_version"}` using `os.Executable` + `os.Stat` for binary size and `/proc/self/status` (`VmRSS`/`VmHWM`) on Linux or `GetProcessMemoryInfo` (`psapi.dll` via `golang.org/x/sys/windows`) on Windows.

The Node probe (`spikes/l1-footprint/node-idle.mjs`) imports `../../aux/packages/aux-sdk/src/index.ts`, idles for 15 s, and prints `{"node_version","rss_bytes_idle","heap_used"}` from `process.memoryUsage()`. Note: Pi packages are not in the repository yet, so `node-idle.mjs` currently measures Node + `@trellis/aux-sdk` only and will need re-measurement once Pi is added.

Both `measure.sh` (Linux) and `measure.ps1` (Windows) build the Go probe with `CGO_ENABLED=0 -trimpath -ldflags "-s -w"` (stripped) and without `-s -w` (unstripped), run both probe builds plus `node-idle.mjs`, pass the JSON outputs to `go run .`, print the summary table with PASS/FAIL per target, and exit non-zero if any target fails.

---

## 2. How to Run

### Linux

```bash
cd spikes/l1-footprint
go vet ./...
GOOS=windows GOARCH=amd64 go vet ./...
go test ./...
bash measure.sh
```

### Windows (PowerShell, with `go` and `node` on `PATH`)

From the repo checkout or an unpacked kit directory containing `spikes/l1-footprint` and `aux/packages/aux-sdk`:

```powershell
cd spikes\l1-footprint
go vet ./...
go test ./...
powershell -ExecutionPolicy Bypass -File .\measure.ps1
```

---

## 3. Result (orchestrator real-host run, 2026-11-20)

Probe links tsnet (tailscale.com v1.104.7, 43 tsnet symbols present in the unstripped build), nats-server v2.15.3 with JetStream running, cedar-go v1.9.3 evaluating one policy, modernc.org/sqlite v1.62.0 with 10k rows in WAL. Built `CGO_ENABLED=0 -trimpath -ldflags "-s -w"`, go1.27.4. Idle for 15 s before measuring.

| Metric | Target (arch 3.5) | Linux (Ubuntu host) | Windows 11 (Ryzen) |
|---|---|---|---|
| core binary, stripped | <= 80 MB | 33.9 MiB | 34.3 MiB |
| core binary, unstripped | info | 49.6 MiB | - |
| core RSS idle | <= 150 MB | 31.8 MiB | 35.3 MiB (peak 36.0) |
| idle agent (Node + aux-sdk) RSS | <= 120 MB | 81.8 MiB (node v26.8.1) | 59.5 MiB (node v26.13.0) |

Verdict: PASS on both OSes, with roughly 2x headroom on binary size and ~4x on core RSS. The Node figure is aux-sdk only; Pi is not in the repo yet, so the agent RSS must be re-measured when Pi lands (budget left: ~38 MiB on Linux).
