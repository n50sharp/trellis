---
title: K6 close_app phrases and chat_hints
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_070e3c03
id: l-e7a065f0
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/chat_actions.test.ts
  - aux/packages/mission/src/assist/chat_actions.ts
---

Decided: widened pageActionOf close_app in aux/packages/mission/src/assist/chat_actions.ts to accept close it/this/that/app/the app/the app in the canvas and unique openApps or KNOWN_PROGRAMS matches, because previously only exact 'close app' / 'close the app' matched and 'close it' fell through to the model. Ruled out matching bare 'close <word>' unconditionally because mid-sentence phrases, 'close mission X', and files must still reach the model. Added aux/packages/mission/src/assist/chat_hints.ts with CHAT_HINTS and chatHintsReply for help / what can I type.
