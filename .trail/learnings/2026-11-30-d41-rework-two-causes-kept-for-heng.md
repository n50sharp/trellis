---
title: "D41 rework: two causes kept for D42"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_3b0fa52c
cost: { minutes: 1, tokens: 1725 }
id: l-29407d64
scope: repo
status: active
replaces: l-fa8e29e4
src: agent
touches:
  - core/internal/broker/service.go
  - core/internal/fleetd/canvas.go
---

Decided: everything in the earlier D41 learning (l-fa8e29e4) holds; its Watch-out about the overlord page is a confirmed cause, and the minion-page /ops/stop hook has no route behind it. Both need files outside card t_3b0fa52c (core canvas.go / broker ttl, panes.ts or a node Stop route), so Cheng's rule keeps them for CHANGELOG row D42 instead of a D41 rework.
Cause 1, late approval on the fleet page: the core fixes the app.act ttl at 120 s (core/internal/broker/service.go appActTTL; store.go Decide answers E_EXPIRED or E_CONFLICT after it). core/internal/fleetd/canvas.go approve() then refuses the overlord Agent Chat Approve, and assist-panel.mjs only falls back to /mission/api/assist/approval on 404, 405 or 501. PaneActor.approve() in pane/src/controller/act.ts keeps the action waiting on this node's LocalDecisions, so a late Approve reaches it from the minion or bare node page only. The fix for D42 is in the core ttl or canvas.go approve(), or the fleet page using the node route.
Choice inside the owned files: the rolling-wait pending notice carries HELD_NOTE (exported from act.ts) in its summary: too late to approve on the fleet page, approve on this machine's own page, or ask the agent to try again. The card then does not look actionable on the fleet page for 15 min without saying so. The first pending notice is unchanged. Test: act.test.ts, first D41 test.
Cause 2, Stop on a minion: minion_pages.ts hooks POST /ops/stop (finish listener calls approvals.cancelAll), but nothing on the minion pages server answers /ops/stop (restart.ts createRestartHttpHandler takes /ops/restart only; ui.handle takes /mission/api/* and /ops/setup/provider), so the request ends in the 405 branch. Open approvals close through stop.mjs POSTing {decision: cancel, all: true} to /mission/api/assist/approval. A Stop that reaches the node some other way does not close that node's approvals until a route exists. The hook stays, with a comment, for that route; AgentControl.stopAll() is what it should call.
Tried and ruled out: re-raising a fresh core request every 120 s (a new request id is a second chat card and changes core-facing behaviour); editing assist-panel.mjs or assist/approvals.ts for a too-late message (not owned by this card).
Watch out: D41 item (2) is met on the node's own page and by the Stop button on pages that mount stop.mjs, not for a late fleet-page Approve or a node-side Stop; keep the CHANGELOG wording to that until D42 lands.
