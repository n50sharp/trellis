---
title: "New chat: a failed sessions save must not leave the old chat on screen"
author: Heng
date: 2026-12-07
branch: v1013-r162
id: l-1c610b61
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
---

Decided (R163, same root as R162): on Windows New chat's sessions-map write hit EPERM, /assist/new answered 500, and both windows (assist-panel.mjs newChat, add-on sidepanel startNewChat) showed the raw error and kept the old messages. Now: createAssist.newChatInfo retries the sessions save and never fails the call; save() in createAssist retries once and throws SaveFailed, which ask() turns into the plain line SAVE_FAILED_LINE (saveKeep for saves after the answer exists); assist-panel.mjs buildAssistUrl sends session_id after New chat on every history read (a poll without it follows the node's saved session and brings old messages back); on any node failure the window makes a local session id and starts empty; the add-on does the same through startNewChatSession in sidepanel_api.ts. Watch out: every new history read in assist-panel.mjs must pass customSessionId, and the old rule 'a node that names no session never clears the window' (D101) still holds.
