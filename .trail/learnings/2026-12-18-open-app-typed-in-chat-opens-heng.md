---
title: open app typed in chat opens the Open app form with no app
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_c1969f72
cost: { minutes: 6, tokens: 78064 }
id: l-5927f2c7
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/chat_actions.test.ts
  - aux/packages/mission/static/chat_cards_r198.test.mjs
  - aux/packages/mission/src/assist/chat_actions.ts
  - aux/packages/mission/static/chat-cards.mjs
  - docs/v1.3.2/oa0-open-app-chat.md
---

Decided (v1.3.2 oa1, cause proven in docs/v1.3.2/oa0-open-app-chat.md): pageActionOf in aux/packages/mission/src/assist/chat_actions.ts now reads 'open [the|an|a] app[s]' and '(open|show) [me] [the] open app (panel|form)' as open_app with args.app '' and say 'Opening the Open app form.' (rule sits at the top of the Open / close app section, before the IN_CANVAS and generic open rules). Before, 'app' is in NOT_AN_APP so appOf returned undefined and the last open rule fell through to return undefined, a model turn. static/chat-cards.mjs open_app: an empty app clicks .open-app-btn only when aria-expanded is exactly 'false' (a second press would close the form) and answers 'The Open app form is open. Type an address and press Open.'; it never touches .open-app-url, .open-app-machine or .open-app-open and does not need them to exist. Ruled out: removing 'app' from NOT_AN_APP (would make 'open app' an app called 'app'); changing operate.mjs (not needed, the toggle already mounts the form). Watch out: the rule is anchored, so 'open the app on effibit01' and 'open app store' still go to the model, and 'open app in the canvas' is not read (IN_CANVAS is not stripped for this rule). Callers pass args through: wire_ui_minion.ts canvasAddressOf regex finds no address in '' so it stays undefined; no kheira:page-action listener (assist-panel.mjs, minion-operate.mjs, floating.mjs) takes open_app. Not done here: the button stays hidden (operate.css), 'open <unknown name>', and the model's advice text (oa2). Tests: chat_actions.test.ts and chat_cards_r198.test.mjs 'oa1: ...'.
