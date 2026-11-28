---
title: "R33 4b launch.as: Windows path now reachable, still unverified on a real host"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_8a537e11
cost: { minutes: 2, tokens: 44316 }
id: l-c63a0512
scope: repo
status: active
replaces: l-87e93cd7
src: agent
---

Corrects the earlier 4b learning, which implied the Windows launch worked. Two gaps blocked it and are fixed: (1) accounts.Manager.Credential returned E_UNAVAILABLE whenever cfg.Helper was set, so proc.buildSpec failed before Launcher.Launch ever reached supervisor.WithRemote/priv.Client.LaunchAs; it now returns an empty password with no error because the helper logs the account on itself (SystemOps.ResetPassword per launch, held only in the helper). (2) priv.LaunchPolicy.Check accepted TRELLIS_CORE_SOCKET only as an absolute agent-<name>.sock path, but the Windows core sets the pipe \\.\pipe\trellis-core-agent-<name> (proc agentEndpoint); winPipe in internal/priv/launch.go now allows exactly that shape. Linux isolation: serve_proc.go sets proc.Service.CoreDir=<stateDir>/core when helper+!sameUser, so the agent socket lives under the helper's --root and the EPERM->ACL.ApplyACL fallback in proc_linux.go listenOS can succeed. Watch out: tests use fakes (no real Windows logon, no real setfacl); an end-to-end run on real hosts is still owed. trellisd is at 49992/50000 so no room for more wiring there.
