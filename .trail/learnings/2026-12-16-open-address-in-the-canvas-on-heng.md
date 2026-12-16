---
title: "'open <address> in the canvas' on the minion page chat is opened in code, not by the model"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_16c564d5
cost: { minutes: 7, tokens: 151298 }
id: l-eb84c82e
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
  - aux/packages/tools/src/pane.test.ts
  - aux/packages/mission/src/assist/chat_actions.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/minion_pages.ts
---

## Decided
createMinionChat askInner (aux-node/src/wire_ui_minion.ts) reads the owner's words with pageActionOf (the grammar Agent Chat on the overlord uses) and, for 'open <address> in the canvas' with no machine named, calls openInPageCanvas instead of starting a turn. Why: the minion agent left real_browser out or never sent false, and with the add-on paired browser_ext.ts implicitReal sends such an open to a tab in the owner's Edge (K49). pane_open's description (tools/src/pane.ts) now says so too, for opens the model still drives.
## Tried and ruled out
Calling MinionPaneHost.open directly or posting only /mission/api/minion/open-app. handleMinionOpenApp is a closure in minion_pages.ts, so the chat posts to its own loopback route; and that route ignores the body's canvas field, so without a second POST /mission/api/minion/canvas the reply would say 'in the Kheira canvas' while Main canvas kept the pane shown before.
## Watch out
- canvas on pane_open or in an open-app body never picks the browser; only real_browser false does.
- Words pageActionOf does not know (a reworded ask, a bare word, a host ending BARE_HOST lacks, 'on <machine>', more than 12 words) still go to the model and depend on the tool text.
- The reply of this path is not a ledger row, so it is not among the lines restored after a restart.
- Not done here: closing the Edge tab of an earlier open, mission-run opens beyond the tool text, a live check on the owner's machine.
