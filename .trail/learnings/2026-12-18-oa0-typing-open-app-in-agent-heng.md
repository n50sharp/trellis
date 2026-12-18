---
title: "oa0: typing 'open app' in Agent Chat goes to the model, no rule reads it"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_e32ca467
cost: { minutes: 26, tokens: 109169 }
id: l-063bb074
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/chat_actions.ts
---

Decided: the cause of owner item 14 is aux/packages/mission/src/assist/chat_actions.ts pageActionOf: NOT_AN_APP (:107) contains 'app', appOf (:118-124) returns undefined for 'app' and 'an app', and the last open rule (:232-237) fires only for an app, address, quote, .exe or KNOWN_PROGRAMS name, so 'open app' / 'Open app' / 'open an app' fall to 'return undefined' (:238) and the model answers (live on Ryzen 18 Dec, headless Chrome on the Overlord operate page: four POST /mission/api/assist, msg_id am_..., no page_action, .open-app-form hidden after each). operate.css:1184-1187 hides .open-app-btn with display:none !important, so the form has no other way in. Ruled out: chat-cards.mjs open_app (:306) is fine, it just never gets the call; 'open osiris' going to the model is by design (a bare unknown name may be a mission), not part of the bug. Watch out: the Overlord model, asked 'open app', really opens a pane in the connected browser (it opened x-225255467-cc5072); close it with POST /mission/api/missions/<id>/close-app {node_id,pane_id}, never /ops/stop. The minion page has no open-app-slot at all (only operate.html:150), so the fix there is code-read only, not run. oa1 test text is in docs/v1.3.2/oa0-open-app-chat.md and was NOT run on main. NOT done: oa1 fix, minion page live run (both minions offline).
