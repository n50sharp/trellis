---
title: "v1.5.0 ax2: on a Windows system install Kheira runs its own copy of Claude Code"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_94deb3d5
cost: { minutes: 60 }
id: l-3e9c71a4
scope: repo
status: active
src: agent
touches:
  - core/internal/claudebridge/own.go
  - core/internal/claudebridge/own_windows.go
  - core/internal/claudebridge/own_other.go
  - core/internal/claudebridge/claudebridge.go
  - core/internal/egress/bridge.go
  - auxiliary/packages/mission/src/welcome/api.ts
  - auxiliary/packages/mission/src/welcome/claude_login.ts
---

## Decided
- When trellisd runs as the Windows system account, claude is started only from `<Program Files>\Trellis\claude`. `claudebridge.System` (core/internal/claudebridge/own_windows.go) builds that bridge; `Bridge.find` (claudebridge.go) is the one place that picks the program, for requests and for the model list. Everywhere else `own` is nil and nothing changed.
- Each version is its own file, `claude-<version>.exe`, and the highest version is the one that runs. So nothing is ever replaced, a running claude is not touched, and there is no moment without a program. `own.take` (own.go) keeps the newest and the one before it.
- The copy is made under `new-*.exe`, then its signature and its version are checked on the copy, not on the installed file. The version comes from the file's version resource (`fileVersion`), so nothing is started before it is checked.
- `signedBy` names the certificate Windows checked the file against (wintrust `WTHelperGetProvCertFromChain`). It does not share code with `verifyExeSignature` (core/cmd/trellisd/doctor_sign_windows.go), which shows the first certificate in the file: good enough for a text in doctor, not for a decision.
- `own.keep` looks at start, then once a day; while there is no copy it looks every minute. An installed file that was not taken is left alone for an hour unless it changes (`ownRetryAfter`), because one copy is about 320 MB.
- claude's PATH in this mode is a fixed list of Windows' own folders (`ownPath`), not the machine's PATH filtered.
- The Welcome page follows the same rule in its own language: `ownClaude` and `resolveClaude` (auxiliary/packages/mission/src/welcome/api.ts). `resolveClaude` answers program and env together and takes the place of `resolveClaudeCommand` and the exported `scrubbedClaudeEnv` that learning l-86bdd366 names.

## Tried and ruled out
- One fixed name, claude.exe, moved aside on an update: Windows does not let a running program be overwritten, and between the two renames there is no program at all.
- Giving `egress.ClaudeBridge` a second parameter and starting the daily check in serve_egress.go: `System` does it, so serve_egress.go did not change.

## Watch out
- Folder, file names and PATH are written twice, in own.go and in api.ts. `TestOwnFolderAndPATH` and the test "ax2: only the Windows system account has an own folder" hold the same two values; change all four together.
- The core knows the system account by its SID, the Welcome page by its profile folder (`os.userInfo().homedir` ends in `\config\systemprofile`), because Node cannot read a SID.
- npm puts a claude.cmd on PATH. `nativeProgram` takes the claude.exe of the npm package beside it; a claude.cmd without that file is refused, a script has no signature.
- The tests run on Linux, where own_windows.go is only vetted. NOT RUN yet: the real signature and version check (`TestRealClaudeSignatureAndVersion`, set KHEIRA_REAL_CLAUDE), the closed folder, and a request and sign-in as the system account with the short PATH.
