---
title: R31 rules travel in bus.hello
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_b2dd7728
cost: { minutes: 3, tokens: 59333 }
id: l-20305bd9
scope: repo
status: active
src: agent
---

Decided: the agent runs as trellis-a-<agent> and cannot read the 0700 aux state dir, so AgentManager (agents.ts, option rules, fed by api.ts loadRules(stateDir)) puts the rendered rules text (Welcome name filled) into the bus.hello profile as profile.rules; loop.ts uses profile.rules and only falls back to loadRules(stateDir) when it is undefined (old node, tests). Empty string = no rules. Minion page chat (wire_ui_minion.ts createMinionChat, dep agentName) now applies applyNamePrefix. Watch out: rules are read per agent launch, so a renamed Welcome name or edited rules.md reaches an agent at its next start; non-owned files agents.ts, api.ts, types.ts, wire_ui_minion.ts were edited because the review required it.
