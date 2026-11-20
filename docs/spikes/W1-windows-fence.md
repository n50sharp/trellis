# Spike W1 / N S7: Windows Network Fence, Job Object, and Named-Pipe DACL

| Field | Value |
|---|---|
| Spike | W1 / N S7 (`docs/spec/03-architecture.md` §3.4, §14) |
| Gates | E05-S03, E05-S10 (`docs/spec/01-prd.md`), T013, T015 (`specs/002-m1-one-node/tasks.md`) |
| Date | 2026-11-20 |
| Status | **PASS** on Ryzen (Bitdefender + Trend Micro active, Defender passive), 2026-11-20; Defender-only run still open |
| Code & Tests | `core/spikes/w1-winfence/` |
| Cross-build check | `cd core && go vet ./spikes/... && GOOS=windows GOARCH=amd64 go vet ./spikes/... && GOOS=windows GOARCH=amd64 go build -o /dev/null ./spikes/w1-winfence` |
| Run on Windows (Admin) | `w1-winfence.exe` (or `cd core && go test -v -tags privileged ./spikes/w1-winfence`) |

---

## 1. Question & Pass Condition

From `docs/spec/03-architecture.md` §3.4 and §14 (Spike N S7 / W1):

- **Question:** On a real Windows 11 host with Windows Defender active, can the core:
  1. Create a non-admin local user (`trellis-test-w1`) with interactive and RDP logons denied and service logon granted;
  2. Enforce a per-user outbound network fence using Windows Filtering Platform (`fwpuclnt.dll` directly via `golang.org/x/sys/windows.NewLazySystemDLL`, no external WFP Go module) keyed to that user's SID that blocks outbound `ALE_AUTH_CONNECT` (IPv4 + IPv6) except `127.0.0.1` / `::1` ports `20000-20099`;
  3. Launch a child process as that user inside a Job Object (`KILL_ON_JOB_CLOSE`, 256 MiB job memory limit, 32 active process limit) where outbound `1.1.1.1:443` and loopback `:30001` fail while loopback `:20001` succeeds;
  4. Leave the parent process's own outbound `1.1.1.1:443` connection unaffected;
  5. Enforce a named-pipe DACL (`\\.\pipe\trellis-test-w1`) admitting only that user's SID and `SYSTEM`, and verify `GetNamedPipeClientProcessId` + client token SID; and
  6. Remove all created WFP filters, sublayer, provider, user account, pipe, and staging files cleanly?
- **Pass condition:** All six steps report `"pass"` in the emitted JSON report on a real Windows 11 host with Defender enabled.

---

## 2. Method

The spike binary `core/spikes/w1-winfence` (`package main`, cross-compilable on Linux with a `!windows` stub and full implementation under `//go:build windows`) executes the following six steps in order, cleaning up in `defer` even if an intermediate step fails, and prints a single JSON report (`{"ok": bool, "steps": [{"step": ..., "status": "pass|fail", "detail": ...}]}`):

### Step 1: Restricted Local User (`user_windows.go`)
- Generates a 32-byte cryptographically random ASCII password (`crypto/rand`) containing uppercase, lowercase, digits, and symbols to satisfy Windows password complexity policies.
- Calls `netapi32.dll!NetUserAdd` (level 1, `USER_PRIV_USER`, `UF_SCRIPT | UF_DONT_EXPIRE_PASSWD`) to create `trellis-test-w1` (deleting any stale `trellis-test-w1` first).
- Resolves the user's SID (`windows.LookupSID`) and checks `NetUserGetLocalGroups` to confirm `trellis-test-w1` is not in `Administrators`.
- Opens the local LSA policy (`advapi32.dll!LsaOpenPolicy`) and calls `LsaAddAccountRights` to grant `SeServiceLogonRight` (required by `LOGON32_LOGON_SERVICE`) and set `SeDenyInteractiveLogonRight` ("Deny log on locally") + `SeDenyRemoteInteractiveLogonRight` ("Deny log on through Remote Desktop Services").

### Step 2: Per-User WFP Outbound Fence (`wfp_windows.go`)
- Loads `fwpuclnt.dll` via `windows.NewLazySystemDLL("fwpuclnt.dll")` and opens a BFE engine session (`FwpmEngineOpen0`).
- Inside a WFP transaction (`FwpmTransactionBegin0` / `FwpmTransactionCommit0`), registers provider `"Trellis"`, a dedicated sublayer (`Weight: 0x7FFF`, fixed deterministic GUID), and four filters on `FWPM_LAYER_ALE_AUTH_CONNECT_V4` and `FWPM_LAYER_ALE_AUTH_CONNECT_V6`:
  1. **v4 Permit Loopback Range (weight 10, `FWP_ACTION_PERMIT`):** `FWPM_CONDITION_ALE_USER_ID` == self-relative SD `O:SYG:SYD:(A;;CC;;;{SID})` (`FWP_SECURITY_DESCRIPTOR_TYPE`), `FWPM_CONDITION_IP_REMOTE_ADDRESS` == `127.0.0.1/32` (`FWP_V4_ADDR_MASK`, host byte order `0x7F000001`), `FWPM_CONDITION_IP_REMOTE_PORT` in `20000..20099` (`FWP_MATCH_RANGE`, `FWP_RANGE_TYPE`).
  2. **v4 Block Outbound (weight 1, `FWP_ACTION_BLOCK`):** `FWPM_CONDITION_ALE_USER_ID` == `{SID}` SD.
  3. **v6 Permit Loopback Range (weight 10, `FWP_ACTION_PERMIT`):** `FWPM_CONDITION_ALE_USER_ID` == `{SID}` SD, `FWPM_CONDITION_IP_REMOTE_ADDRESS` == `::1/128` (`FWP_V6_ADDR_MASK`), `FWPM_CONDITION_IP_REMOTE_PORT` in `20000..20099`.
  4. **v6 Block Outbound (weight 1, `FWP_ACTION_BLOCK`):** `FWPM_CONDITION_ALE_USER_ID` == `{SID}` SD.
- Note on `FWPM_CONDITION_ALE_USER_ID`: WFP evaluates user identity conditions via an access check (`FWP_ACTRL_MATCH_FILTER = 0x1`, SDDL `CC`) against a self-relative `SECURITY_DESCRIPTOR` (`FWP_SECURITY_DESCRIPTOR_TYPE`), not a raw SID blob.
- Struct ABI layouts (`fwpmFilter0` 200 bytes on amd64, `fwpmFilterCondition0` 40 bytes, etc.) are asserted in `wfp_windows_test.go`.

### Step 3: Child Launch as Restricted User in Job Object + Network Probes (`child_windows.go`, `main_windows.go`)
- Logs on `trellis-test-w1` using `advapi32.dll!LogonUserW` with `LOGON32_LOGON_SERVICE` (`5`).
- For each child launch, creates a fresh Job Object (`windows.CreateJobObject` + `windows.SetInformationJobObject` with `JobObjectExtendedLimitInformation`): `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_ACTIVE_PROCESS`, `JobMemoryLimit = 256 MiB`, `ActiveProcessLimit = 32`.
- Starts loopback TCP listeners on `127.0.0.1:20001` and `127.0.0.1:30001` (and `[::1]:20001`, `[::1]:30001` when IPv6 loopback is available).
- Spawns `w1-winfence.exe child` suspended (`CREATE_SUSPENDED | CREATE_NO_WINDOW`) via `CreateProcessAsUser` (falling back to `CreateProcessWithTokenW` if an interactive Administrator session lacks `SeAssignPrimaryTokenPrivilege` and gets `ERROR_PRIVILEGE_NOT_HELD`), assigns the process to the fresh Job Object, verifies `IsProcessInJob` + `QueryInformationJobObject` limits, then calls `ResumeThread`.
- If the executable resides in a user-private directory (such as `%LOCALAPPDATA%\Temp\go-build...`) that denies `trellis-test-w1` read/execute access, stages a copy under `%ProgramData%\trellis-test-w1` with ACL `(SY:GA, BA:GA, {SID}:GA)` and cleans it up in Step 6.
- The child dials `1.1.1.1:443` (must fail), `127.0.0.1:20001` (must succeed), and `127.0.0.1:30001` (must fail) — plus `[::1]:20001` (succeed) and `[::1]:30001` (fail) when `[::1]` listeners bind — and writes JSON results for parent verification.

### Step 4: Parent Egress Check (`main_windows.go`)
- The parent process (running as the caller's Administrator account, outside the `trellis-test-w1` SID) dials `1.1.1.1:443` and asserts the connection succeeds, confirming the WFP fence is scoped to `trellis-test-w1` only.

### Step 5: Named Pipe DACL + Client PID & SID Verification (`pipe_windows.go`)
- Creates `\\.\pipe\trellis-test-w1` with `FILE_FLAG_FIRST_PIPE_INSTANCE | FILE_FLAG_OVERLAPPED | PIPE_REJECT_REMOTE_CLIENTS` and protected DACL `D:P(A;;GA;;;SY)(A;;GA;;;{SID})`.
- Negative check: when the caller is not `SYSTEM`, opens `\\.\pipe\trellis-test-w1` from the parent process and verifies `ERROR_ACCESS_DENIED`.
- Positive check: spawns `w1-winfence.exe child pipe \\.\pipe\trellis-test-w1` inside the Job Object as `trellis-test-w1`, accepts the connection, reads `"ping\n"`, verifies `GetNamedPipeClientProcessId` matches the child PID, resolves the client token SID via `ImpersonateNamedPipeClient` + `OpenThreadToken` + `GetTokenUser` and verifies it matches `trellis-test-w1`'s SID, replies `"pong\n"`, and closes the pipe.

### Step 6: Cleanup (`main_windows.go`, `wfp_windows.go`, `user_windows.go`)
- Closes the pipe (and verifies `CreateFile` no longer sees it), closes the user token and each child's Job Object handle, deletes the 4 WFP filters, sublayer, and `"Trellis"` provider inside a WFP transaction and closes the engine, calls `LsaRemoveAccountRights` + `NetUserDel` for `trellis-test-w1`, and removes `%ProgramData%\trellis-test-w1`.

---

## Findings

1. **`FWP_DATA_TYPE` values above `FWP_SINGLE_DATA_TYPE_MAX` (`fwptypes.h`):**
   In `fwptypes.h`, composite condition types follow `FWP_SINGLE_DATA_TYPE_MAX = 0xff`: `FWP_V4_ADDR_MASK = 0x100`, `FWP_V6_ADDR_MASK = 0x101`, and `FWP_RANGE_TYPE = 0x102`. Using sequential enum indices (`19`, `20`, `21`) fails `FwpmFilterAdd0` with `FWP_E_INVALID_ENUMERATOR` (`0x8032001d`). With `0x100`/`0x101`/`0x102`, all 4 WFP filters install cleanly on Windows 11 and steps 1–4 pass: `trellis-test-w1` is blocked on `1.1.1.1:443` and `127.0.0.1:30001`, allowed on `127.0.0.1:20001`, and parent egress to `1.1.1.1:443` succeeds.
2. **`AssignProcessToJobObject` `ERROR_ACCESS_DENIED` across multiple `CreateProcessWithTokenW` children:**
   When run from an interactive elevated Administrator shell (which lacks `SeAssignPrimaryTokenPrivilege`), `CreateProcessAsUser` returns `ERROR_PRIVILEGE_NOT_HELD` and the spike falls back to `CreateProcessWithTokenW`. `CreateProcessWithTokenW` delegates to the Secondary Logon service (`seclogon`), which places each spawned child into its own internal job object without breakaway. Under Windows 8+/11 nested job rules, `AssignProcessToJobObject(hJob, hProc)` succeeds on a process that is already in a job only if `hJob` is **empty** (or already sits in that exact nested job hierarchy). Reusing Step 3's non-empty `jobHandle` (bound to child 1's `seclogon` job hierarchy) for Step 5's pipe child (placed in a separate `seclogon` job) therefore fails with `ERROR_ACCESS_DENIED` (Error 5). Creating a fresh Job Object per child launch resolves this (`fresh_job=true`), while production `trellisd` running as `LocalSystem` under `TrellisBoot` uses `CreateProcessAsUser` directly without `seclogon`.

---

## 3. Result

**PASS** (orchestrator real-host run, 2026-11-20, commit 266e638). Host: Ryzen (`ngom-ryzen5800x`), Windows 11, elevated Administrator over ssh; active AV Bitdefender + Trend Micro (Defender passive). 6/6 steps pass, exit 0, no leftover user.

- User `trellis-test-w1`: not in Administrators; service logon right granted, local and RDP logon denied; 32-byte random password.
- WFP: provider `Trellis`, own sublayer, 4 filters (ALE_AUTH_CONNECT v4+v6) keyed to the user's SID.
- Child as that user, inside a Job Object (256 MiB, 32 processes, kill on close): 1.1.1.1:443 **blocked**, 127.0.0.1:20001 and [::1]:20001 **allowed**, 127.0.0.1:30001 and [::1]:30001 **blocked**.
- Parent (Administrator) to 1.1.1.1:443: **allowed**. So the fence is per user, not machine wide.
- Pipe DACL (SYSTEM + agent SID only): the owner's own SID is **denied**; the agent child connects; `GetNamedPipeClientProcessId` and the client token SID match the launched child.
- Cleanup: filters, sublayer, provider, user, pipe, job and staging dir removed.
- First run failed on wrong WFP enum values and on job reuse; both are explained under Findings and fixed.
- Consequences for T013/T015: launch from the LocalSystem service with `CreateProcessAsUser` (no seclogon); use one fresh Job Object per launch; copy the WFP enum constants and their pinning test. Still open: run on a Defender-only host.
