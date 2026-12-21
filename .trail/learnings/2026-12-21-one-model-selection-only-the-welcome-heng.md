---
title: "One model selection: only the Welcome save picks the main model; a missing or failing model never becomes another one, except the profile fallback list"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_3b1ce37a
cost: { minutes: 1, tokens: 3700 }
id: l-e5c0b113
scope: repo
status: active
replaces: l-4afcebda
src: agent
touches:
  - docs/v1.4.0/cu17a/other-silent-model-defaults.md
  - docs/v1.4.0/cu17a-claude-model-list.md
  - scripts/model-gate/run.sh
---

decided: aux-node/src/agent_profiles.ts mainModelProfiles(configDir) is the one list of agents on the main model (every agents/*.toml except OWN_MODEL_PROFILES = background). welcome.ts save uses it on the overlord and on a minion; the minion page's old built-in list was overlord+assistant, so a minion's real agent (worker) never got the model. loop.ts refuses to start an agent whose model is not in models.toml. vision_analyze asks through model_call.ts lookAtPicture, the chat turn's own client (openStream), because the Claude bridge answers only text/event-stream; it writes a usage row with lane vision.
decided: a live provider list never changes the selected model. ensureOverlordAgentProfiles (agent_profiles.ts) and reconcileLiveModels (welcome.ts) renamed a saved model to a similar id, which can be a different model; both only raise limits now.
kept on purpose: the profile fallback list in model_call.ts nextChainModel still moves a turn to another model when a profile has a fallback line. Six tests outside the card pin it; whether it goes is the owner's open question. Other places left as they are: docs/v1.4.0/cu17a/other-silent-model-defaults.md.
ruled out: a second request builder for pictures (vision_model.ts had one, JSON only); taking any other catalog model when the selected one fails; raising the test time limit when agent-runtime hung (the cause was one test, see below).
ruled out for now: a live Claude model list. Claude Code answers control_request initialize with its models and no model call, but it needs a core bridge route (docs/v1.4.0/cu17a-claude-model-list.md).
not done: scripts/model-gate/run.sh has not passed live. It fails on an app without this fix (no vision usage row, overlord-plan not rewritten), so it must be run after the next install on Ryzen. matchStaleModel in model_table.ts is called only by its own test now.
watch out: a test that builds AgentRuntime with a model missing from its catalog throws before its cleanup is registered, and the whole agent-runtime run hangs until the 7 minute stall guard (session_warm_r200.test.ts did this). A fake upstream for vision_analyze must stream (anthropic_text), not answer JSON. regress-page-chat/remote.sh node cannot carry a probe over about 2.3 KB (Windows command line limit); model-gate/probe.sh sends it on stdin.
