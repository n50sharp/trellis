---
title: Order card needs the minion approval events kept by the chat
author: Heng
date: 2026-11-25
branch: main
id: l-ba485929
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_trust_overlord.ts
---

Decided: wireTrustOverlord's MissionChat.apply wrapper keeps approval_requested/decided/expired that MissionChat drops (no mission_id or task_id: a minion broker writes core audit.Approval, request_id only). Order grouping (mission/src/trust/orders.ts) joins them to the mission through the waiting pane_action's approval_request_id, so without them no order card row ever appeared on the real path (unit tests fed projectChat directly). Watch out: kept approval events of other missions are inert (toMessage has no mission for them; addRow checks the mark's mission). Test: wire_trust_overlord.test.ts replicated minion approvals join the order card.
