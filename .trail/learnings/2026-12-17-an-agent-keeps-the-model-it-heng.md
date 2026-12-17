---
title: "An agent keeps the model it started with; Welcome shows welcome.json, not the agent files"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_5ba5d76c
cost: { minutes: 29, tokens: 184244 }
id: l-94c8a1e7
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/model_reload.test.ts
  - docs/v1.3.2/mr0-model-reload.md
  - core/cmd/trellisd/serve_egress.go
  - core/internal/claudebridge/claudebridge.go
  - aux/packages/mission/src/welcome/welcome.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/agents.ts
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/wire_services.ts
  - core/internal/egress/bridge.go
---

Decided (mr0, diagnosis only): a running agent process reads its model once, at bus.hello (aux-node/src/agents.ts:762 loadBusProfile; agent-runtime/src/loop.ts:229 defaultModel, :584 per-turn). startAgent (agents.ts:480) reuses the running process, so a Welcome save or a hand edit of agents/*.toml reaches a turn only after the 30-min idle stop (agents.ts:43) or an aux restart. On the main machine a mission step runs on agent 'overlord', not 'worker' (fleet.ts:274-278). Welcome's view() shows welcome.json's model (mission/src/welcome/welcome.ts:180), so a hand edit never shows there. Proof: aux-node/src/model_reload.test.ts, 3 tests skipped 'mr0: fails on main, mr1 fixes' (failing Ryzen run f3ecdb4f2a in docs/v1.3.2/mr0/). Ruled out: a per-agent Claude sign-in. Every agent's Claude call is run by trellisd itself (core/cmd/trellisd/serve_egress.go:46, core/internal/claudebridge/claudebridge.go:210-262), so all agents share one login. Watch out: (1) Ryzen log times are UTC while the owner speaks Singapore time (UTC+8): '22:07' = 14:07Z. (2) In a fake-core test the hello answer is recorded after startAgent resolves; match the hello by the launch_id startAgent returns, or you read the old one. (3) Welcome never writes overlord-plan.toml (wire_ui_overlord.ts:409). NOT done here: the fix (mr1, held); why the chat answered on 17 Dec is not proven (no model in 'assist timing' lines).
