---
title: "overlord trust wiring: chat drops trust kinds, SOP dirs"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_bc46d1ca
cost: { minutes: 1, tokens: 44449 }
id: l-46702602
scope: repo
status: active
replaces: l-f066eba4
src: agent
touches:
  - aux/packages/aux-node/src/wire_trust_overlord.ts
---

wire_trust_overlord.ts composes recommendations.project and orders.project into one setTrustProjector. MissionChat.apply only keeps CHAT_KINDS, so the wiring wraps chat.apply and pushes mission_recommendation*, pane_action onto chat.events/seen. The chat ApprovalsPort decide is a no-op for order: ids. missions.ts now passes skillsDirs, memory and runTurn, so SOP source and correlation turn exist on the real path. SOPs also come from <home>/skills of every live agent.created ledger event (ledger.read filtered, as passthrough.ts reads homes), because the configDir/skills dir is not where agents or docs put SOP skills. Watch out: modes push 'to' is the bare node id.
