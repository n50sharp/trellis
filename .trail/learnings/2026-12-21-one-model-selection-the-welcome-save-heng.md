---
title: "One model selection: the Welcome save writes every agent but background, and nothing falls back to another model"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_3b1ce37a
cost: { minutes: 48, tokens: 784818 }
id: l-4afcebda
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/vision_model.ts
  - docs/v1.4.0/cu17a/needs-grant-1-required.patch
  - docs/v1.4.0/cu17a/needs-grant-2-no-renaming.patch
  - scripts/model-gate/README.md
  - scripts/model-gate/gate.py
  - scripts/model-gate/selftest.sh
  - docs/v1.4.0/cu17a-claude-model-list.md
  - scripts/model-gate/probe.sh
  - scripts/model-gate/probe.mjs
  - scripts/model-gate/run.sh
---

decided: aux-node/src/agent_profiles.ts mainModelProfiles(configDir) is the one list of agents on the main model (every agents/*.toml except OWN_MODEL_PROFILES = background). welcome.ts save uses it on the overlord and on a minion; the minion page's old built-in list was overlord+assistant, so a minion's real agent (worker) never got the model. loop.ts refuses to start an agent whose model is not in models.toml. vision_analyze asks through model_call.ts lookAtPicture, the chat turn's own client (openStream), because the Claude bridge answers only text/event-stream; it writes a usage row with lane vision.
ruled out: a second request builder for pictures (vision_model.ts had one, JSON only); taking any other catalog model when the selected one fails.
ruled out for now: a live Claude model list. Claude Code answers control_request initialize with its models and no model call, but it needs a core bridge route (docs/v1.4.0/cu17a-claude-model-list.md).
watch out: a test that builds AgentRuntime with a model missing from its catalog now throws before its cleanup is registered, and the whole agent-runtime run hangs until the 7 minute stall guard (session_warm_r200.test.ts did this). scripts/model-gate/run.sh fails on any app without the vision usage row. regress-page-chat/remote.sh node cannot carry a probe over about 2.3 KB (Windows command line limit); model-gate/probe.sh sends it on stdin. The 'claude upstream answer' line of agents was not found in trellis-aux.log on Ryzen.
