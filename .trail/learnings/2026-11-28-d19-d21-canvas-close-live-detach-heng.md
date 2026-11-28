---
title: "D19-D21 canvas close, live detach, empty Talk-to hint"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_e08a1e05
cost: { minutes: 13, tokens: 118004 }
id: l-db74ebe8
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/open-app.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/src/canvasstate/state.ts
  - aux/packages/mission/src/canvasstate/api.ts
  - aux/packages/mission/src/canvasstate/state.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
---

Decided: ONE Close app per canvas (open-app.mjs closeBtn) shown whenever the slot has a key (operate.mjs applyCanvasChoice -> setClosable(Boolean(key))); onAppClose closes whatever the canvas shows (owner app: remove_pane; agent/ext/board pane: close-app then slot=''). Removed the separate #open-main-btn/#open-second-btn (they only re-committed the pull-down; change already commits). D20: ext tabs already flow via createBrowserExt.panes().list -> livePanes -> agent_panes and the 2s canvas poll; the real bug was renderPanePickers falling back to the default pane when a saved slot key vanished, so a detached tab's slot showed another app. Now a saved key missing from the pickers means empty; undefined (never chosen) still takes the default. D21: assist-panel.mjs drawTalk shows .assist-talk-hint when agentList is empty; server MissionChat.agents already lists review/done tasks as not running. Watch out: assist-panel.css is not in the card's owns, so the hint has no own style.
