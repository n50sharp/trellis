---
title: "Add-on chat approvals use the node's own assist approval route"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_c67de092
cost: { minutes: 12, tokens: 210111 }
id: l-cd37421f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/minionui/r109.test.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/aux-node/src/panes.test.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/browser-ext/static/manifest.json
  - aux/packages/mission/src/browserext/browserext.test.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/mission/static/assist-panel.mjs
---

Decided: the add-on side panel decides approval messages (GET /mission/api/assist screen browser, msg.approval) through POST /mission/api/assist/approval with the add-on's bearer token; that route is already reachable by the add-on (core canvas.go isBrowserExtAllowedPath allows /mission/api/assist/ and minion_pages originOk allows chrome-extension), so no new route in mission/src/browserext. Pure logic (buildChatItems, mergeAssistPoll, applyApprovalDecision, decideChatApproval) lives in browser-ext/src/sidepanel_api.ts so node --test can cover it without a DOM; sidepanel.ts only draws. First answer wins: mergeAssistPoll never lets a poll with the old pending row bring the buttons back, and a 409 from the node is shown then re-polled. Thinking: sidepanel.ts keeps waiting (own send) and remoteWorking (node says working); minionui/ui.ts now sets working on GET /mission/api/assist while POST ask is pending (counter asking) or MinionChat.working() is true, so the shared assist-panel.mjs draws Thinking on the minion page. Ruled out: the core /canvas/approvals route for the add-on (not on the extension allow-list, Go file outside this card). Watch out: an overlord approval for a minion pane (non run: id, has node) is decided by the core canvas route as human:login, the node route only knows its own localDecisions and run: approvals, so the add-on may get E_CONFLICT for those. D63: service.ts request() timeout says 'The browser add-on is out of date: update it' when the session said hello without open_tab or with a version below CURRENT_EXT_VERSION; bump CURRENT_EXT_VERSION together with browser-ext static/manifest.json (a test keeps them equal). D71: panes.ts now passes ctx.stateDir to createBrowserExt, but aux-node/src/main.ts startPanes call does not pass stateDir (auxApiServer?.stateDir), so with only --aux-state the pairing file is still in the default folder until main.ts adds that one line.
