---
title: R31 default rules in every agent prompt
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_b2dd7728
cost: { minutes: 8, tokens: 109354 }
id: l-af7244ef
scope: repo
status: active
src: agent
---

Decided: rules text lives in agent-runtime/src/default_rules.ts; the agent process reads <state>/rules.md and welcome.json itself at session start (loop.ts getOrCreateSession -> buildSystemPrompt, right after persona, frozen prefix), because bus.hello profile comes from agents.ts/config.ts and the runtime never reads aux config. aux-node/rules_home.ts creates rules.md on first start (wire_services startServices) and never overwrites; {{name}} token keeps Welcome renames from clobbering owner edits. Rule 4 in code: assist.ts applyNamePrefix on say (idempotent, skips JSON); deps.agentName='' disables (older tests). Ruled out: editing agents.ts/config.ts to push rules via the profile (not in owns). Watch out: the agent process must see the same state dir (TRELLIS_AUX_STATE or the per-OS default) - a custom --state dir not exported to the core's agent env means rules.md/welcome.json are not found (defaults + name Trellis apply). Minion page chat (aux-node/wire_ui_minion.ts createMinionChat) is NOT prefixed in code yet; it was outside owns - add applyNamePrefix(say, readAgentName(stateDir)) there.
