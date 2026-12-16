---
title: "Reasoning effort per model in setup, wired on overlord and minion"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_b338ba2f
cost: { minutes: 1, tokens: 2624 }
id: l-82c4f6f8
scope: repo
status: active
replaces: l-4c69c03f
src: agent
touches:
  - aux/packages/aux-node/src/config.ts
  - aux/packages/mission/src/minionui/ui.ts
---

## Decided
- The owner's effort is one line, reasoning_effort, in the model's [model.<id>] section of models.toml (welcome.ts save). Default = no line. A preset gets the reasoning capability only while it has an effort, so choosing Default keeps the request identical to an unconfigured model; a model hand-flagged reasoning/thinking keeps its flag.
- model_call.ts modelStream calls pi's streamSimple when reasoningEffortOf(model) is set and stream otherwise.
- types.ts toPiModel sets compat only with an effort: supportsDeveloperRole false on openai-completions (else pi moves the system prompt to the developer role) and forceAdaptiveThinking on the Claude ids in ADAPTIVE_THINKING (else pi asks for a thinking budget).
- Welcome GET/PUT carry reasoning_efforts (model id -> level) because overlord and minion share createWelcome().get() but serve the live model list from different routes.

## Tried and ruled out
- Passing options.reasoning to pi's plain stream(): pi-ai 1.5.2 reads it only in streamSimple.
- streamSimple for every call: its anthropic branch adds thinking {type: disabled} when no reasoning option is given, so an unconfigured model would get a different request body.
- The reasoning capability on every preset that can reason: pi changes the request for reasoning models even with no effort.

## Watch out
- A new per-model setting must be added to aux-node/src/config.ts loadModelsCatalog and to mission/src/minionui/ui.ts saveWelcome as well as mission/src/welcome/api.ts, because the first two rebuild their data from a fixed key list and silently drop unknown keys: the runtime would never see it, or a minion's pick would be lost.
- saveWelcome and the api.ts PUT must leave an absent reasoning_effort absent, because absent keeps the saved value while "" clears it.
- The catalog is read at bus.hello, so a changed effort reaches an agent only when it next starts.
- Request-shape tests in model_call.test.ts use a fake upstream, so they do not show that a real provider accepts the body.
