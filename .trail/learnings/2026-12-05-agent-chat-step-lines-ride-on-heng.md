---
title: "Agent Chat step lines ride on the chat's own poll and are built where the turn runs"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_caf8556d
cost: { minutes: 19, tokens: 504220 }
id: l-187ead2c
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.test.mjs
  - aux/packages/browser-ext/src/sidepanel_r123.test.ts
  - aux/packages/mission/src/assist/assist-panel-r124.static.test.ts
  - aux/packages/mission/static/assist-panel-r123.test.mjs
  - aux/packages/mission/static/assist-panel-r124.test.mjs
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/aux-node/src/wire_ui_overlord_r124.test.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
---

Decided (R124): the step lines come from the tool events aux-node already gets for a turn (wire_turns.ts onEvent), turned into plain lines by mission/src/assist/steps.ts createStepFeed, and sent as 'steps' on GET /mission/api/assist while working; no new route or poll, no agent-runtime change. Finished steps hang on the reply message so the page, the add-on (sidepanel_api.ts buildChatItems) fold them into 'N steps'. Overlord: observeChatEvents also matches rolled sessions sid~rN. Minion: createMinionChat passes onEvent itself. Ruled out: showing typed text (pane_act kind type: 'text' is what is typed, maybe a password, so only the ref is named). Watch out: finished steps live in memory only, a node restart drops them; approval notices carry no chat id so they reach every chat with a running turn; mission/static/assist-panel.test.mjs allows localStorage only for the verbose choice; a new static .mjs module would need minion_pages.ts to serve it.
