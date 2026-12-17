---
title: Effort choice shows for a model in use we know nothing about
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_b4ac9b8d
cost: { minutes: 9, tokens: 144601 }
id: l-a28a7473
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/welcome/welcome.test.ts
  - aux/packages/mission/static/welcome.test.mjs
  - aux/packages/mission/src/welcome/welcome.ts
  - aux/packages/mission/static/welcome.mjs
  - aux/packages/mission/static/welcome.html
  - aux/packages/mission/src/welcome/api.ts
  - aux/packages/mission/src/minionui/ui.ts
---

## Decided
The Welcome page shows Reasoning effort for the model in use when that model is neither in the provider catalogue nor flagged reasoning in models.toml. The owner's overlord runs a model that only exists in the live Nous list, so the earlier 'known reasoning models only' rule hid the control completely. The server names that model in `reasoning_unknown` (and gives it an entry in `reasoning_efforts`); the page adds the note 'Sent only if the model supports it'. Catalogue models known not to reason stay hidden. The minion page drops the entry and stays as it was.

## Watch out
For an unknown model the choice is NOT in effect: the page leaves reasoning_effort out of the PUT, and save() would not write it anyway (it writes only for catalogue reasoning or flagged models). The pick lives on the page until a reload. Making it take effect needs a way to learn that the model reasons; that is not done. Because an unknown model has an entry in state.efforts, any new 'has an entry = send it' check must also exclude state.unknownModels.

In the code: reasoningEfforts() in aux/packages/mission/src/welcome/welcome.ts; markUnknownModel(), renderEffort(), submit() in aux/packages/mission/static/welcome.mjs; #effort-unknown-note in welcome.html.
