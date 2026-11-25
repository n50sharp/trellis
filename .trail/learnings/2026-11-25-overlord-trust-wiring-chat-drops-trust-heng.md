---
title: "overlord trust wiring: chat drops trust kinds"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_bc46d1ca
cost: { minutes: 8, tokens: 127481 }
id: l-f066eba4
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_trust_overlord.ts
  - aux/packages/aux-node/src/wire_trust_overlord.test.ts
---

wire_trust_overlord.ts composes recommendations.project and orders.project into one setTrustProjector. MissionChat.apply only keeps CHAT_KINDS, so mission_recommendation*, pane_action never reached the projector: the wiring wraps chat.apply and pushes them onto chat.events/seen (private fields, runtime access). The chat ApprovalsPort decide is wrapped so order: ids are a no-op (browser posts each row to /canvas/approvals). missions.ts passes only port/append/router/missions/tasks/chat/config/onError, so skillsDirs, memory, runTurn are OPTIONAL deps: until missions.ts passes them there is no SOP source and no correlation turn. Watch out: modes push 'to' is the bare node id.
