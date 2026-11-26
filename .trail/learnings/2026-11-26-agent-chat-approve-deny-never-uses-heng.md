---
title: Agent Chat Approve/Deny never uses core approvals.decide
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_340f7b05
cost: { minutes: 9, tokens: 172883 }
id: l-6c599850
scope: repo
status: active
src: agent
touches:
  - core/internal/api/api.go
  - aux/packages/aux-node/src/agent_control.ts
  - aux/packages/aux-node/src/agent_control.test.ts
---

Decided: the aux socket principal is 'aux' (PermAux) and core/internal/api/api.go MethodPermissions gives approvals.decide/list/show to PermAdmin only, so the core refuses any approvals.decide from aux. Agent Chat therefore never calls it (agent_control.ts createAgentControl no longer takes a core). Overlord page: the browser POSTs the core canvas route /canvas/approvals/<id> {decision,node} (human:<login>; core fleetd/canvas.go approve, decideRemote forwards to the node that owns the escalation). The overlord chat lists approvals via handleAssist({approvals}) (GET /mission/api/assist now merges approvals.messages(); wire chain main.ts -> startServices chatApprovals -> startMissions -> wireUiOverlord). A minion pane acted on via the overlord: pane_route.ts createPaneOpMinion forwards each ChatApprovals notice of that pane as an interim terminal.out {approval_notice}; wire_ui_overlord.ts feeds it to the overlord chat with node set and extends the pane-op timeout to the approval wait. Minion page (127.0.0.1:4480, no /canvas/ route): its own /mission/api/assist/approval route decides through pane LocalDecisions (pane/src/controller/local_decisions.ts); act.ts approve() races escalation.status against it, and a local Approve skips escalation.consume (the core never saw a decision). Ruled out: a core admin call from aux; adding a /canvas/ route to minion_pages. Watch out: tests must not use a fake core that accepts approvals.decide; agent_chat_approvals.test.ts models the Go canvas route only by setting the owning node's escalation state.
