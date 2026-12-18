---
title: "cs0 Claude sign-in: Kheira's claude runs as SYSTEM, sign in as that account"
author: Heng
date: 2026-12-18
branch: main
cost: { minutes: 45 }
id: l-6250292a
scope: repo
status: active
src: agent
touches:
  - core/internal/claudebridge/claudebridge.go
  - aux/packages/mission/src/welcome/api.ts
  - aux/packages/agent-runtime/src/errors.ts
---

decided: on a system install every agent's Claude call is a claude process started by trellisd as SYSTEM (core/internal/egress/bridge.go:27-28, core/internal/claudebridge/claudebridge.go:232), so the login that counts is SYSTEM's (C:\Windows\System32\config\systemprofile\.claude), not the owner's. The 17 Dec 'not signed in' came from SYSTEM's claude with no .credentials.json while ngomc had one. cs0 recommends A2: aux (same OS user as trellisd, core/cmd/trellisd/main.go:709-720) runs 'claude auth login --claudeai' with pipes, shows the link in Welcome, writes the pasted code to stdin; Claude Code keeps and refreshes the login, Kheira stores nothing.
ruled out: Kheira's own OAuth with the token in the vault (A1): Anthropic forbids collecting or intermediating session tokens (docs/v1.3.0 K54 lines 193-219). claude setup-token driven by Kheira: it prints nothing without a terminal (tested 2.1.346), so it cannot be piped.
watch out: hints at aux/packages/mission/src/welcome/api.ts:184 and agent-runtime/src/errors.ts:374-378 say 'run claude auth login on this machine', which signs in the wrong account on a SYSTEM install. On Ryzen SYSTEM runs C:\Users\ngomc\.local\bin\claude.exe via the machine PATH: a user-writable exe run as SYSTEM. Not yet proven: that a pasted code through stdin finishes the login (cs1 live check).
