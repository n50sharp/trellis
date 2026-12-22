---
title: "No model needs a computer_use mark: saved models and Welcome carry none, and nothing reads it"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 10, tokens: 143216 }
id: l-72acb226
scope: repo
status: active
replaces: l-aea07a31
src: agent
touches:
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/mission/src/welcome/welcome.ts
  - aux/packages/mission/static/welcome.mjs
  - docs/v1.4.0/cu38/README.md
---

## Decided
The per-model computer_use mark of cu5 is gone (cu38, owner 22 Dec 2026), because a list of model names meant a rebuild for every new model. lookupModelCapabilities and supportsComputerUse do not exist; desktop control follows from a running turn (agent-runtime/src/session_store.ts, get computerUse).
A computer_use word in models.toml is accepted and not read. Welcome (mission/src/welcome/welcome.ts) does not write it, and its computer_use_models answer lists every model that has a section.
## Tried and ruled out
Writing the mark for every model at save time: sections saved earlier would still miss it. A DeepSeek preset in providers.ts: the owner said no (cu5, Q7).
## Watch out
aux-node/src/models_catalog.ts passes no input/input_modalities on (read again in cu40), so Welcome's live check for image input finds nothing for those rows.
