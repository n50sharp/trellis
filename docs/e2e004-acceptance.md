# Spec 004 End-to-End Acceptance (T037)

Recorded pass of the nine spec-004 acceptance scenarios ([specs/004-m1-agent-remembers/spec.md](../specs/004-m1-agent-remembers/spec.md), lines 35–66) as a single privileged TypeScript suite (`scripts/e2e004/`) executed end-to-end against real `trellis-boot` + `trellisd serve`, real OS agent accounts and sandboxes, real core vault + Cedar policy + egress proxy, real `trellis-aux` (`node.db` + `ledger.db`), real `trellis-agent` + `trellis` CLI, and a local fake Anthropic upstream (no external network calls).

## Deliverables

- Runner scripts: [scripts/e2e004.sh](../scripts/e2e004.sh), [scripts/e2e004.ps1](../scripts/e2e004.ps1), [scripts/e2e004-lxd.sh](../scripts/e2e004-lxd.sh), [scripts/e2e004-win.sh](../scripts/e2e004-win.sh)
- Shared suite & host helpers: [scripts/e2e004/suite.ts](../scripts/e2e004/suite.ts), [scripts/e2e004/host.ts](../scripts/e2e004/host.ts), [scripts/e2e004/bundle.ts](../scripts/e2e004/bundle.ts), [scripts/e2e004/rpc.ts](../scripts/e2e004/rpc.ts), [scripts/e2e004/upstream.ts](../scripts/e2e004/upstream.ts)
- Usage guide: [scripts/README.md](../scripts/README.md)
- Captured logs: [docs/e2e004-linux.txt](e2e004-linux.txt), [docs/e2e004-windows.txt](e2e004-windows.txt)

## Product Bug Found & Fixed

- **`auxiliary/packages/agent-runtime/src/bus.ts` (`JsonRpcPeer`)**: When `trellis-aux` started a fresh `trellis-agent` process and sent `turn.run` immediately after `bus.hello` resolved, `JsonRpcPeer` could receive the `turn.run` request frame before `new AgentRuntime()` called `this.bus.onRequest(...)`, returning `E_NOT_FOUND: method not found: turn.run` during Scenario 1. Fixed by queuing incoming requests in `pendingIncoming` until `onRequest()` registers the handler, with a regression test added in `auxiliary/packages/agent-runtime/src/helpers.test.ts`.

## Linux Pass (root inside clean Ubuntu 24.04 LXD container)

Command:
```bash
bash scripts/e2e004-lxd.sh
```

Captured output ([docs/e2e004-linux.txt](e2e004-linux.txt)):
```text
=== SETUP spec-004 e2e (linux/x64) ===
--- SETUP OK (root=/tmp/trellis-test-e4-VJ5TfF, agentA=e4a4c92, agentB=e4b9bb8)
=== RUN   S1_RememberAndRecall
--- PASS: S1_RememberAndRecall (4.58s)
=== RUN   S2_ValidityAndProvenance
--- PASS: S2_ValidityAndProvenance (2.54s)
=== RUN   S3_RebuildFromLedger
--- PASS: S3_RebuildFromLedger (0.63s)
=== RUN   S4_Skills
--- PASS: S4_Skills (1.66s)
=== RUN   S5_Notes
--- PASS: S5_Notes (1.22s)
=== RUN   S6_ContextAndCompaction
--- PASS: S6_ContextAndCompaction (15.43s)
=== RUN   S7_HistorySearchAndGrep
--- PASS: S7_HistorySearchAndGrep (0.00s)
=== RUN   S8_Handover
--- PASS: S8_Handover (5.79s)
=== RUN   S9_SecretsStayOut
--- PASS: S9_SecretsStayOut (0.19s)
CLEANUP OK: no test users, hosts entries, sockets, pipes, or ProgramData test dirs left
E2E004 PASS (9/9 scenarios)
```

## Windows 11 Pass (LocalSystem via Task Scheduler on `ryzen`)

Command:
```bash
bash scripts/e2e004-win.sh
```

Captured output ([docs/e2e004-windows.txt](e2e004-windows.txt)):
```text
=== SETUP spec-004 e2e (win32/x64) ===
--- SETUP OK (root=C:\ProgramData\trellis-test-e4-bNVzJK, agentA=e4ab5ea, agentB=e4b8ad6)
=== RUN   S1_RememberAndRecall
--- PASS: S1_RememberAndRecall (9.15s)
=== RUN   S2_ValidityAndProvenance
--- PASS: S2_ValidityAndProvenance (2.13s)
=== RUN   S3_RebuildFromLedger
--- PASS: S3_RebuildFromLedger (0.60s)
=== RUN   S4_Skills
--- PASS: S4_Skills (1.40s)
=== RUN   S5_Notes
--- PASS: S5_Notes (0.96s)
=== RUN   S6_ContextAndCompaction
--- PASS: S6_ContextAndCompaction (13.03s)
=== RUN   S7_HistorySearchAndGrep
--- PASS: S7_HistorySearchAndGrep (0.00s)
=== RUN   S8_Handover
--- PASS: S8_Handover (5.87s)
=== RUN   S9_SecretsStayOut
--- PASS: S9_SecretsStayOut (3.86s)
CLEANUP OK: no test users, hosts entries, sockets, pipes, or ProgramData test dirs left
E2E004 PASS (9/9 scenarios)
e2e004 exit 0 (output in C:\ProgramData\trellis-e2e004-run\docs\e2e004-windows.txt)
E2E004_WIN_EXIT 0
```

## Carried Items Verified

1. **`@trellis/aux-sdk` Windows named-pipe tests**: Verified `auxiliary/packages/aux-sdk/src/index.test.ts` uses `\\.\pipe\trellis-test-...` on `win32`; ran `pnpm -r test` natively on Windows 11 (`ryzen`) with `@trellis/aux-sdk` passing **12/12** (`0` failures, `0` skipped) and `WIN_PNPM_TEST_RC=0` across all workspace packages.
2. **`C:\ProgramData\Trellis\` cleanup check**: `scripts/e2e004/host.ts` scans both `C:\ProgramData` and `C:\ProgramData\Trellis\` for any `trellis-test*` leftovers during teardown; confirmed empty on `ryzen`.
