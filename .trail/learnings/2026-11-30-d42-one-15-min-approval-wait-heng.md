---
title: "D42: one 15 min approval wait; Stop on the minion answers /ops/stop"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_6811794b
cost: { minutes: 1, tokens: 1707 }
id: l-c2a028ae
scope: repo
status: active
src: agent
touches:
  - core/internal/broker/appact.go
  - core/internal/api/pane_tools.go
---

Decided: the owner has 15 min to answer an approval, one constant. pane controller APPROVAL_HOLD_MS (pane/src/controller/act.ts) is the source; APPROVAL_WAIT_MS equals it; core broker appActTTL (core/internal/broker/appact.go) is the same 15 min so a late Approve on the overlord page is accepted (test: 14 min ok, 16 min E_EXPIRED); agent-runtime pane-host TIMEOUT_MS.act = APPROVAL_HOLD_MS + 30 s, imported from the pane controller, no second copy. HELD_NOTE only shows on the held path (core request ran out before the hold), which the defaults do not reach. The minion server answers POST /ops/stop (minion_pages.ts) with 200 and calls AgentControl.stopAll (option stopAll, falls back to approvals.cancelAll, the same function in production), so a waiting pane action ends approval_stopped and a terminal OK watcher hears a Deny. Ruled out: a relay for late approvals; raising the TTL was safe, broker MaxWait only caps one long poll wait_ms, not the request life. Watch out: escalation.status long poll is capped at 120 s by core api/broker.go (MaxWait), so the poll loop uses APPROVAL_POLL_MS = 120 s and never APPROVAL_WAIT_MS as wait_ms. Any 15 min wait also needs every layer between the agent and the machine to allow it: core/internal/api/pane_tools.go paneCallTimeout pane.act (180 s) and tools/src/pane.ts act tool timeoutMs (180 s) cut the agent's call early while the action keeps waiting on the machine.
