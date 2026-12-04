---
title: New chat on the minion page and add-on stays empty (D101) (touches fixed; late replies dropped)
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_84d56ed3
cost: { minutes: 9, tokens: 5252 }
id: l-d5bc818a
scope: repo
status: active
replaces: l-3ca861ec
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_minion_d101.test.ts
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/browser-ext/src/sidepanel_approvals.test.ts
  - aux/packages/browser-ext/src/sidepanel_d101.test.ts
  - aux/packages/mission/src/minionui/d101.test.ts
  - aux/packages/mission/src/minionui/d101_panel.static.test.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/static/assist-panel-d101.test.mjs
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/browser-ext/src/sidepanel.ts
---

Decided: the minion page's GET /mission/api/assist (minionui/ui.ts) drops every approval line asked before the last New chat unless it is still pending (both createMinionChat.history and the nodeRunApprovals merge in ui.ts, via chatSince), and names the chat session as session_id; the page panel (static/assist-panel.mjs seenChatSession) and the add-on (browser-ext sidepanel_api.ts applyChatPoll) empty their own list when that id changes, so a New chat pressed in one window empties the other on its next poll. An answer that arrives after New chat is not pushed into the new log (createMinionChat ask compares generation). Ruled out: keeping approvals in the log and filtering by the add-on's own session_id (the minion page has ONE shared log and ignores the add-on's session id; the cause was approvals that were never cleared, plus windows that only ever add lines and never remove them). Watch out: the overlord's GET (mission/src/assist/api.ts, not touched) names no session_id, and both clients treat a missing id as 'no change', so do not make them clear on missing; mergeAssistPoll still only takes approval lines, plain lines come from the add-on itself.
Watch out: a turn still running when New chat is pressed must not land in the new chat: assist-panel.mjs submitPrompt and sidepanel.ts compare a chatGeneration taken before the POST (bumped by New chat) and drop the late reply.
