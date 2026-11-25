---
title: ui minion agent comes from fleet defaultAgent
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_1f03a57f
cost: { minutes: 2, tokens: 40729 }
id: l-7b459ef8
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.ts
---

wireUiMinion takes agent: () => Promise<string|undefined> (fleet.ts defaultAgent, passed at the wireUiMinion call); core has no agent.list so asking the core socket always failed. One terminal handler per agent name is cached so its seen set blocks redelivered terminal.run. fleet.ts one-line call change was needed (not in owns).
