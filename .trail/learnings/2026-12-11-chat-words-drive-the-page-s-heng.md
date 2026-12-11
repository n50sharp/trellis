---
title: "Chat words drive the page's own controls, and replies carry their card in the msg_id"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_07b9f6d7
cost: { minutes: 30, tokens: 350012 }
id: l-35367474
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/mission/static/chat_cards_r198.test.mjs
  - aux/packages/aux-node/src/wire_chat_actions.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/assist/chat_actions.ts
  - aux/packages/mission/src/assist/chat_actions_a2.test.ts
  - docs/design/2026-12-11-r198-chat-words.md
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/open-app.mjs
  - aux/packages/mission/static/terminal.mjs
---

Decided: R198-A2 page words (open/close app, learn, memory, new chat, steps, plan/audit/findings/rules, per-minion mode, terminal filter/machine/command, clear finished/show older, full screen, see-through) are read by a fixed grammar in mission/src/assist/chat_actions.ts pageActionOf and handled in handle() before the model; static/chat-cards.mjs createPageActions is the ONE dispatcher and runs each action through the page's existing control (clicks the Open app form's Open, the learn Start/Stop, the Per minion select, the terminal form submit, #ops-drawer tabs, .assist-verbose-toggle, .assist-new-chat, #tasks-clear/#tasks-older) so every check and approval of the button stays (terminal command still waits for Run, allow box is the owner's tick, mode toward fewer checks asks in the chat). A page part can take an action first via the cancelable document event kheira:page-action (card G should listen there for full_screen/see_through). W1 done: wire_ui_overlord.ts chatActionHostOf + setChatActionHost (runs = missionLineNames(id).run, minus one for draft/planned; restart = core node.restart {target:aux,node}, no node for this machine's own id). Watch out: assist-panel.mjs insertAnswer keeps only msg_id and say of the POST answer and applyAssistPoll never updates a known line, so a1's confirm card never showed live; the card or page action now rides in the reply msg_id (act-<id>~c~ / ~p~ base64url JSON; chat_actions.ts replyId, chat-cards.mjs replyPayload). Clean fix needs api.ts + assist-panel.mjs (not owned): pass the fields and drop the carriage. Watch out: the minion page's chat is wire_ui_minion.ts, not api.ts, so page words there still reach the machine agent until it calls pageActionReply(text) first. Ruled out: bare 'stop watching' as learn stop (it is R50's watch-job stop word in api.ts STOP_WORD); 'open <any word>' (only URLs, quoted names, known programs, or '... on <machine>'); a server-side host for page actions (would not work on the minion page and duplicates the widgets' logic). r198_split.test.mjs forbids the test machine's name, localStorage and innerHTML in chat-cards.mjs.
