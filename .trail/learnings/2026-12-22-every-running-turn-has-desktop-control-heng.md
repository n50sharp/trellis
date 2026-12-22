---
title: Every running turn has desktop control; no model flag or name list
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_2c0d85c8
cost: { minutes: 13, tokens: 159425 }
id: l-d85f830d
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_table.test.ts
  - aux/packages/agent-runtime/src/session_store.test.ts
  - aux/packages/agent-runtime/src/types.test.ts
  - aux/packages/mission/src/welcome/welcome.test.ts
  - aux/packages/tools/src/desktop_program.test.ts
  - docs/v1.4.0/cu38/README.md
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/agent-runtime/src/model_table.ts
  - aux/packages/agent-runtime/src/types.ts
  - aux/packages/tools/src/desktop_program.ts
---

Decided (cu38, owner 22 Dec 2026): ToolContext.computerUse is true whenever a turn runs (aux/packages/agent-runtime/src/session_store.ts get computerUse), whatever the model. supportsComputerUse (types.ts) and lookupModelCapabilities with its DeepSeek 1214 rule (model_table.ts) are deleted. A 'computer_use' word in models.toml is accepted and not read; Welcome no longer writes it and computer_use_models lists every section (mission/src/welcome/welcome.ts). Why: a list of names meant a rebuild for every new model; claude-opus-5-6 had got no window picture and no pointer verbs.
Ruled out: writing computer_use for every model at save time (sections already saved would still miss it).
Watch out: outside a turn computerUse stays false, so desktop_program answers E_UNAVAILABLE there (tools/src/desktop_program.ts why). Welcome writes 'reasoning' for a live image-input model as before; a dated DeepSeek id saved with no live image answer no longer gets it. Comments in tools/src/app_op.ts and registry.ts, agent-runtime/src/pane-host.ts, aux-node/src/panes.ts and pane/src/desktop/driver.ts still say 'computer_use model' (outside this card's files): read that as 'a running turn'. Not verified with a real model: whether the claude program behind core/internal/claudebridge passes a tool_result picture on. See docs/v1.4.0/cu38/README.md.
