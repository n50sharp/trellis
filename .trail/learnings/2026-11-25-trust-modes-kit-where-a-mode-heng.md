---
title: "trust modes kit: where a mode is enforced, and the chat Approve route for minion pane approvals"
author: Heng
date: 2026-11-25
branch: main
id: l-c3bb9d9a
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/driver/actions.ts
  - aux/packages/aux-node/src/missions.ts
  - core/internal/fleetd/canvas.go
  - core/internal/broker/appact.go
---

Decided (spec 012): a trust mode is enforced in the minion's aux pane driver right after classifyAction (aux/packages/pane/src/driver/actions.ts), through a ModeGate set by LivePaneController.setModeGate; the core stays as is because broker app.act already accepts class none (core/internal/broker/appact.go ParseAppActArgs), so an Operator confirmation of a reversible act is a normal app.act escalation. Watch out: the mission chat's Approve for a non-change approval calls approvals.decide on the overlord core (aux-node/src/missions.ts ApprovalsPort.decide), which is PermAdmin and only knows the overlord's own broker; a minion's pane approval lives on the minion broker and only POST /canvas/approvals/<id> forwards there (core/internal/fleetd/canvas.go decideRemote, live.lease decide_approval). Not verified live. The sprint-13 order card therefore posts each row to /canvas/approvals/<id> with its node. Ruled out: a new fleet kind for Advisor recommendations (minion ledger events reach the overlord by ledger replication since c034372).
