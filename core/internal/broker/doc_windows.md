# Windows Privileged Helper and Broker Channel (T043b)

Specifications: `docs/spec/03-architecture.md` (K3, K5), `docs/spec/05-design.md` (sections 2.1, 2.2, 3.2, 7.3), `docs/spec/01-prd.md` (E05-S07, E05-S10), `specs/005-m1-agent-works-unattended/plan.md` (decision 4).

## 1. Helper Start as LocalSystem

On Windows, `trellisd` runs as a `LocalSystem` (`S-1-5-18`) Windows service. The privileged helper (`trellisd helper`) is started as a direct child of the `trellisd` process — it inherits the core's `LocalSystem` token rather than logging on as a separate user, and runs with:

- **Clean environment:** no environment variables are inherited from the core. Both the helper launch and any command spawned by `WindowsRunner` receive only `platformEnv()` (`SystemRoot` and `PATH=<SystemRoot>\System32`).
- **Explicit handle inheritance list (no leaked handles):**
  - When launched via the `proc` / `supervisor` path (`core/internal/proc/proc_windows.go` `buildSpec` -> `core/internal/supervisor/launch_windows.go` `platformLaunch` / `spawnSuspended`), `isCurrentWindowsUser` selects `windows.CreateProcess` with the current `LocalSystem` token, `spawnSuspended` builds a `windows.NewProcThreadAttributeList(1)` with `windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST` containing only `pipes.inheritableHandles()` (`stdIn`, `stdOut`, `stdErr`), sets `windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_SUSPENDED | windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_UNICODE_ENVIRONMENT`, and assigns the child to a `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Object before `ResumeThread`.
  - When `WindowsRunner` spawns an approved child executable (`defaultWinExec` in `runner_windows.go`), `os/exec.Cmd` sets `cmd.Env = platformEnv()` and `CreationFlags: windows.CREATE_NEW_PROCESS_GROUP | windows.CREATE_UNICODE_ENVIRONMENT`; Go's Windows `syscall.StartProcess` attaches `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` restricted exclusively to the stdio pipe handles, preventing core vault, ledger, approval key, or pipe handles from leaking into the child.

## 2. Windows Command Table (`runner_windows.go`)

- **`service.restart`:** `C:\Windows\System32\sc.exe stop <name>` followed by `C:\Windows\System32\sc.exe start <name>`. `sc.exe` is chosen over `powershell.exe Restart-Service` because `resolve.DefaultCommands()` hashes `C:\Windows\System32\sc.exe` for the action digest, `sc.exe` avoids loading the PowerShell runtime or execution policy, and `<name>` is validated against `serviceRE`. If `stop` returns `1062` (`ERROR_SERVICE_NOT_ACTIVE`), `start` still runs; if `start` returns `1061` (`ERROR_SERVICE_CANNOT_ACCEPT_CTRL`) or `1056` (`ERROR_SERVICE_ALREADY_RUNNING`) during `STOP_PENDING`, it retries briefly within the action timeout.
- **`pkg.install`:** `winget.exe install --id <pkg> --exact --silent --accept-package-agreements --accept-source-agreements --disable-interactivity` (plus `--version <ver>` when specified), via an injectable `Commands` table and `ExecFunc` so unit tests never install real packages.
- **`exec.raw`:** requires a clean absolute non-UNC path ending in `.exe` (case-insensitive) with no symlink or NTFS reparse point along the path.
- **`fs.write_outside`:** atomic `os.CreateTemp` + `Sync` + `Close` + `os.Rename` in the target directory, after walking every path component from the volume root with `os.Lstat` and `windows.GetFileAttributes` (`FILE_ATTRIBUTE_REPARSE_POINT`) and opening the parent directory with `FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT` to reject symlinks and NTFS junctions.

## 3. Transcript Identity

`WindowsRunner` resolves `os_user` from `windows.GetCurrentProcessToken().GetTokenUser()` via `SID.LookupAccount("")` (producing `NT AUTHORITY\SYSTEM` under `LocalSystem`), records `exe` as the resolved executable path (`os.Executable()` for `fs.write_outside`), and `pid` as the spawned child PID (`os.Getpid()` for `fs.write_outside`).

## 4. Broker Channel Security (E05-S10)

- `core/internal/proc/proc_windows.go` (`listenOS`) opens `\\.\pipe\trellis-core-agent-<agent>` via `api.ListenWithSID(path, agentSID)` with protected SDDL `D:P(A;;GA;;;SY)(A;;GA;;;%s)`, `FILE_FLAG_FIRST_PIPE_INSTANCE`, and `PIPE_REJECT_REMOTE_CLIENTS`.
- `api.pipeListener.Accept` captures `GetNamedPipeClientProcessId`, and `api.Server.ServeConn` calls `pipeConn.ResolvePeer()` (`ImpersonateNamedPipeClient`, falling back to `OpenProcessToken` only if anonymous) before handling any request.
- On **every** JSON-RPC call in `api.Server.handleLine`, `s.resolvePrincipal(peer)` invokes `proc.Service.agentPrincipal`, which checks both `peerOK(p)` (`strings.EqualFold(p.SID, agentSID)`) and `peerIsLaunchOS(p.PID, principal)` (`pidInLaunchJob` -> `jobMemberOS` -> `IsProcessInJob`).
- Calls to `escalate` from non-agent principals (`admin`, `aux`) are rejected with `E_FORBIDDEN` by `api.IsMethodAllowed` (and by `broker.Service.Escalate`), while wrong-SID or exited-job callers on an agent pipe are rejected by `agentPrincipal` with `E_UNAUTHENTICATED`.
