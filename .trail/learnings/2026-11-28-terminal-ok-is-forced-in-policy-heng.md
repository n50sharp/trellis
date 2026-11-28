---
title: Terminal OK is forced in policy.decide; chat account name fits Windows
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_b5825333
cost: { minutes: 14, tokens: 212668 }
id: l-8fc2c43a
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/terminal.ts
  - aux/packages/tools/src/policy.ts
  - aux/packages/agent-runtime/src/escalate.ts
  - core/internal/policy/policy.go
  - core/internal/api/api.go
  - aux/packages/agent-runtime/src/loop.ts
---

Decided (D14): every agent exec.run asks the owner. core/internal/policy/exec_ask.go ExecAsk turns a permit into ask for agent principals, applied in api handlePolicyDecide only (NOT Engine.Decide: term.run, the owner terminal, and the broker use Decide and must keep their own approval). Owner switch-off: TRELLIS_EXEC_ASK=off in the core env. aux tools/src/policy.ts decideToolCall waits on ctx.core.approveExec for an exec.run ask (tools/src/owner_ask.ts: core escalate op app.act confirm:true, poll escalation.status, escalation.consume, same wire as the pane approval); no hook = E_POLICY_ASK, never a run. The loop (agent-runtime/src/loop.ts askOwnerToRun) runs in its own process, so notices and a minion-page decision travel over bus methods exec_approval.notice/watch/unwatch (agent_control.ts execApprovalBusHandlers, registered via BUS_EXTENSION_METHODS + wire_services busHandlers). Root cause of the minion no-ask: the no-bundle set and bundles permit exec.run in the workspace; nothing turned that into an ask. Decided (D13): root cause of the missing overlord-assist account on ryzen was the Windows 20-char local user limit: trellis-a-overlord-assist is 25 chars, so accounts.Create always failed (logged only) and D4 fallback hid it. accounts.windowsUserName shortens long names (prefix + 4 letters + sha1 5 hex); listOS maps back through the home dir name. Ruled out: renaming the profile to a short name (wire_ui_overlord.test, skills_home and others pin overlord-assist). Watch out: in no-bundle mode app.act maps to os.escalate which nobundle.cedar forbids, so the terminal OK is refused (fails closed). The minion chat still runs on its first agent (wire_ui_minion.ts agent(), not owned): a minion chat agent needs that file. The overlord's egress profile may list agents by name; a new overlord-assist account may need model egress (check live).
