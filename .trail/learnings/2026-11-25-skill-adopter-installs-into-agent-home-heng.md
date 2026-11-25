---
title: Skill adopter installs into agent home
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_80d7d18e
cost: { minutes: 2, tokens: 51248 }
id: l-418e75e8
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/passthrough.ts
  - aux/packages/aux-node/src/wire_changes_minion.test.ts
---

Reviewer rework: adopter was pointed at <stateDir>/skills, which no agent reads. Now fleet.ts startMinion passes skillsDir (lazy) = resolveAgentHome(core, defaultAgent)/skills; resolveAgentHome is exported from passthrough.ts (env TRELLIS_AGENT_HOMES, then agent.created ledger event, then /var/lib/trellis/agents/<id>), same as PassthroughService. wireChangesMinion resolves it on first adoption because the agent may not exist at wiring time. Watch out: a minion with several agents only adopts into the default agent's home. Known low risk: mission_state_change append precedes the mission_state_ledgered key insert, so a crash between can double one event.
