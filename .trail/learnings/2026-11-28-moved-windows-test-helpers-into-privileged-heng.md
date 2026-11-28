---
title: Moved windows test helpers into privileged test file
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_8a537e11
cost: { minutes: 4, tokens: 50495 }
id: l-092b0bb5
scope: repo
status: active
src: agent
touches:
  - core/internal/accounts/accounts_windows.go
  - scripts/core_size.sh
  - core/internal/proc/proc_linux.go
---

Rework: setProtectedAdminSecurity and enumerateAccountRights were deleted from core/internal/accounts/accounts_windows.go to save size lines, but accounts_privileged_windows_test.go still called them, so GOOS=windows go vet -tags privileged ./internal/accounts/ failed. Moved both into the test file (test files are not counted by scripts/core_size.sh). Watch out: accept does not vet with -tags privileged; run it manually. Open follow-ups outside owns: core/internal/proc/proc_linux.go listenOS chowns the agent socket and fails EPERM for a non-root core in isolation mode; trellis-boot is 619 lines vs budget 600 (was 618 before the card).
Finding 2: Service.listenOS (core/internal/proc/proc_linux.go) chowned the agent socket to the agent uid, EPERM for a normal-user core in isolation mode. Now: chmod 0600 first (chmod after setfacl would reset the ACL mask), then chown; on EPERM and Service.ACL set (wired in cmd/trellisd/serve_proc.go only when helper != nil and not same-user), ask the helper ApplyACL(path, trellis-a-*, write). Same-user and system-install (root core, chown succeeds) unchanged. Watch out: acl.apply only accepts paths under the owner's state dir, so CoreDir must be under it in isolation mode. Ruled out: a socket dir ACL (extra helper call per agent, no gain). Test: core/internal/proc/acl_linux_test.go.
