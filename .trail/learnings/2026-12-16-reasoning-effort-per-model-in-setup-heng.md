---
title: Reasoning effort per model in setup
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_b338ba2f
cost: { minutes: 1, tokens: 3560 }
id: l-4c69c03f
scope: repo
status: active
src: agent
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
- This card could not edit two files the feature also needs: aux-node/src/config.ts loadModelsCatalog copies a fixed key list into the bus.hello catalog, so reasoning_effort must be copied there or the runtime never sees it; mission/src/minionui/ui.ts saveWelcome rebuilds the save input from name/provider/model, so it must forward body.reasoning_effort or a minion's pick is dropped.
- The catalog is read at bus.hello: a changed effort reaches an agent the next time it starts.
- The request shapes are asserted against a fake upstream only.
