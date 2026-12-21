# cu19b: say the real reason when Claude refuses a third-party app, and keep the raw refusal in the log

Card `t_519cd66a`, 21 Dec 2026. Built by `t3-agy` per owner decision ("Give the task to agy not claude").
Changes **message and logging only**. No tool name, no tool offered, no model, no effort, no plan, no fallback, and no `claudebridge.go` code changed.

## What changed

1. **`aux/packages/agent-runtime/src/errors.ts`**
   - In `claudePlanStop`, added the `/third-party apps/i` branch **before** `if (status === 402 || /extra usage/i.test(rawMsg))` (and therefore before its `[1m]` case).
   - For Anthropic's 400 `"Third-party apps now draw from your extra usage, not your plan limits."` (plain and `[1m]`), it now returns:
     - `message`: `Anthropic counts this request as a third-party app and bills it to extra usage, it is not a plan limit; add extra usage credit at claude.ai/settings/usage or pick another model; Kheira stopped and did not switch`
     - `hint`: `Add extra usage credit at claude.ai/settings/usage, or pick another model yourself.`
   - Updated the `claudeUpstreamLog` JSDoc comment to state accurately that the line goes to the agent process's stderr (not `trellis-aux.log`) and lands in `logs/boot.log` when `trellis-boot` runs with `--log`.
2. **`aux/packages/agent-runtime/src/model_call.ts`**
   - Line 420 (`executeWithRetryAndFallback`): changed `turn.effectiveModel.egress_profile === CLAUDE_PLAN_PROFILE` to `onClaudePlan(turn.effectiveModel)` so it matches `classifyProviderError` (line 415) and `lookAtPicture` (line 217) even when `egress_profile` is unset and `provider === "claude"`.
3. **`core/cmd/trellis-boot/main.go`**
   - Added `installService = boot.InstallService` test seam (line 25, matching `installRunner` and `installEnv`) so `case "install"` can be unit-tested on Linux as well as Windows.
   - In `case "install"` (line 99), added `{"--log", logPath}` to the list of flags copied into the service command `sa`, alongside `--bin-dir`, `--state-dir`, and `--owner-keys`.
4. **Tests**
   - `aux/packages/agent-runtime/src/errors_e1.test.ts`: added `describe("cu19b Claude refuses a third-party app", ...)` with tests (1)–(4).
   - `core/cmd/trellis-boot/install_test.go`: added `TestInstallSystemCopiesLogFlag` (test 5).
5. **Trail learning**
   - `.trail/learnings/2026-12-21-cu19b-third-party-refusal-message-and-heng.md` (`l-5913fc2f`).

## What was reused from prior cu19 commits (read-only, no cherry-pick)

Inspected `git show 9929d134 66a1a870 78d01a54` (branch `sf/trellis-harness/t_28ac749a`) without cherry-picking:

- From **`66a1a870`**: the placement and structure of the `/third-party apps/i` branch in `claudePlanStop` (before `status === 402 || /extra usage/i.test(rawMsg)` and before `[1m]`), the `hint` wording, and the corrected JSDoc comment explaining that `claudeUpstreamLog` writes to agent stderr rather than `trellis-aux.log`.
  - **Card-body difference**: `66a1a870` used `...extra usage; it is not a plan limit. Add extra usage credit at claude.ai/settings/usage or pick another model. Kheira stopped and did not switch.` This card body specifies the exact sentence `...extra usage, it is not a plan limit; add extra usage credit at claude.ai/settings/usage or pick another model; Kheira stopped and did not switch`. Per the card rule ("if this body and the design differ, this body wins"), `errors.ts` and `errors_e1.test.ts` use the card body's exact string.
- From **`9929d134`**: the test structure checking both `claude-opus-5-5` and `claude-opus-5-5[1m]` plus the pin keeping `402` and plain `400` extra-usage wording unchanged.
- From **`78d01a54`**: read-only reference for the prior cu19 green run note and `core/cmd/trellis-boot/main.go` line references; nothing copied verbatim.

## Where the raw refusal line lands

- **File**: **`logs/boot.log`** (when `trellis-boot` is installed with `--log <path>`, e.g. `packaging/get/install.ps1:387`).
- **Not `trellis-aux.log`**: `trellis-aux.log` only captures the aux process's own stdout/stderr. Agent processes are launched by the core, and their stderr flows `agent -> trellisd (core/cmd/trellisd/serve_proc.go) -> trellis-boot (core/internal/boot/boot.go)`. Previously, `trellis-boot install` (system mode) dropped `--log` from the service command, so `boot.log` stayed empty when the service had no usable stderr.
- **When it takes effect**: **only after a later install** (or service reinstall) that passes `--log <path>`. Existing installed services keep their old command line until reinstalled.
- If the owner wants the raw refusal inside `trellis-aux.log` specifically, that requires routing agent stderr/errors back to the aux process — a larger change, **not done here**.

## Red and green test runs (Ryzen only)

Both suites ran exclusively on Ryzen via `ryzen-test.sh` and `kheira-accept` (no `go test`, `node --test`, or `pnpm test` on Linux), executed by the unit-test subagent.

### Red run — commit `b38b4ac5` (tests + `installService` seam only, no fix)

- Go (`bash /home/ngom/trellis-demo/ryzen-test.sh . go`):
  ```text
  go: ℹ pass 47 ℹ fail 1
  ✖ --- FAIL: TestInstallSystemCopiesLogFlag (0.00s)
  ✖ FAIL
  ✖ FAIL	trellis.dev/core/cmd/trellis-boot	3.726s
  ✖ FAIL
  ℹ pass 47
  ℹ fail 1
  RYZEN_TEST_END rc=1 sha=b38b4ac5de log=/tmp/ryzen-test-b38b4ac5de-2004878.log
  ```
- `@trellis/agent-runtime` (`/home/ngom/.local/bin/kheira-accept --filter @trellis/agent-runtime test`):
  ```text
  test at src/errors_e1.test.ts:302:3
  ✖ 400 third-party-app refusal aborts with the third-party extra usage wording for plain and [1m] models (10.637264ms)
    AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
    + actual - expected
  RYZEN_TEST_END rc=1 sha=b38b4ac5de log=/tmp/ryzen-test-b38b4ac5de-2006465.log
  retry on Ryzen: agent-runtime
  agent-runtime: ℹ pass 606 ℹ fail 1
  RYZEN_TEST_END rc=1 sha=b38b4ac5de log=/tmp/ryzen-test-b38b4ac5de-2007338.log
  ```
  The other 3 new `cu19b` tests passed on red as expected (402/plain extra-usage wording unchanged, non-Claude `anthropic` provider unchanged, and `claudeUpstreamLog` truncation to 500 chars + token redaction appended to a temp `logs/boot.log`).

### First green attempt — commit `0a0a5012`

- `ACCEPT_RC=1`: Go `pass 48, fail 1` — `gofmt: cmd/trellis-boot/main.go` (no Go test failures; `TestInstallSystemCopiesLogFlag` passed). Fixed in `ca86ccbc` (`core/trellis-boot: gofmt main.go`).

### Green run — commit `ca86ccbc` (exact `accept:` command)

```text
go: ℹ pass 48 ℹ fail 0
RYZEN_TEST_END rc=0 sha=ca86ccbcd4 log=/tmp/ryzen-test-ca86ccbcd4-2009888.log
agent-runtime: ℹ pass 607 ℹ fail 0
RYZEN_TEST_END rc=0 sha=ca86ccbcd4 log=/tmp/ryzen-test-ca86ccbcd4-2012048.log
accept-ok
```

## VERIFIED vs GUESS / NOT PROVEN

| Item | Status | Evidence |
|---|---|---|
| 400 `"Third-party apps now draw..."` (plain and `[1m]`) returns the exact cu19b message | **VERIFIED** (unit test, red then green) | `b38b4ac5` red, `ca86ccbc` green (`pass 607, fail 0`) |
| 402 and plain 400 extra-usage wording unchanged | **VERIFIED** (unit test) | `errors_e1.test.ts` `cu19b` + existing `K54` and `k62p` tests |
| Other providers (`anthropic`) wording unchanged | **VERIFIED** (unit test) | `errors_e1.test.ts` `cu19b` + existing `K54` pins |
| Raw refusal text cut to 500 chars and `sk-ant-...` / `Bearer ...` / `x-api-key` removed before writing to temp `logs/boot.log` | **VERIFIED** (unit test) | `errors_e1.test.ts` `cu19b` + `k62p` `claudeUpstreamLog` tests |
| `model_call.ts:420` logs for `onClaudePlan(turn.effectiveModel)` (covers `provider: "claude"` with empty `egress_profile`) | **VERIFIED** by code inspection + green suite | Not covered by a dedicated unit test (`model_call.test.ts` is outside `owns`) |
| `trellis-boot install --mode system --log <path>` copies `--log <path>` into service args alongside `--state-dir` | **VERIFIED** (unit test via `installService` seam, red then green) | `TestInstallSystemCopiesLogFlag`: `b38b4ac5` red, `ca86ccbc` green (`pass 48, fail 0`, gofmt + linux/windows vet) |
| Live Windows SCM install + service restart writes raw line into real `logs/boot.log` | **NOT DONE** (live gate) | Orchestrator installs later; builder never installs on Ryzen |
| Adding extra usage credit at `claude.ai/settings/usage` makes Claude answer | **GUESS / NOT PROVEN** | Not tried; spends money |
| Routing raw refusal into `trellis-aux.log` | **NOT DONE** (out of scope) | Larger change; logs to `logs/boot.log` with `--log` instead |
| Renaming/prefixing Claude tools (`mcp__...`) or modifying `claudebridge.go` | **NOT DONE** (out of scope) | Declined in `cu19`; owner decision, outside this card |

## Live gate (for orchestrator after a later install)

1. Install a build containing this commit on Ryzen (with `--log`, as `packaging/get/install.ps1:387` passes).
2. Run one refused Claude turn on Ryzen.
3. Confirm:
   - The app displays the new sentence: `Anthropic counts this request as a third-party app and bills it to extra usage, it is not a plan limit; add extra usage credit at claude.ai/settings/usage or pick another model; Kheira stopped and did not switch`
   - `logs/boot.log` contains the JSON warn line `"msg":"claude upstream answer"` with the raw refusal (cut to 500 chars, no tokens).
4. Still seeing the old `"needs extra usage or a billing change on your plan"` sentence = not done.
