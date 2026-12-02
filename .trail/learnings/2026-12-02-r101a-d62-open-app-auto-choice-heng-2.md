---
title: "R101a D62 Open app auto choice (rework: minion timing)"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_c5c8c67b
cost: { minutes: 4, tokens: 58632 }
id: l-0bfda534
scope: repo
status: active
replaces: l-5fab9da9
src: agent
touches:
  - aux/packages/mission/src/openapp/minion.test.ts
  - aux/packages/aux-node/src/browser_ext.test.ts
---

Decided: auto on a minion must answer inside the overlord's 30 s open-app ask (wire_ui_overlord.ts openAppTimeoutMs), so minion.ts passes openTab a waitMs of AUTO_OPEN_TAB_WAIT_MS (15 s, openapp/auto.ts) through the new opts on BrowserExtWiring.openTab (browser_ext.ts) and cuts the whole attempt (browser start plus wait) at AUTO_OPEN_TAB_TOTAL_MS (25 s); then it falls back to Trellis's own browser with the 'did not answer' note instead of the owner seeing a 504. real_browser true keeps the full 45 s wait and the plain error (the owner insisted). Everything else in the earlier learning still holds: paired = BrowserExtService.isPaired(), three-way real_browser (browserMode), browser command lines with one http(s) address become that address (browserLineUrl), local .html files and other programs start as before, agent pane_open follows the same rule, and the window picture op has no CopyFromScreen fallback (not run on real Windows, only the fake helper tests and a parse check). Ruled out: only shortening OPEN_TAB_WAIT_MS globally (would hurt the overlord's own slow-browser start). Watch out: the minion's own local page route in aux-node/src/minion_pages.ts (/mission/api/minion/open-app) still only handles real_browser true and has no auto choice; it is outside this card's files, follow-up R101b. Tests: minion.test.ts (waitMs value, never-answering openTab with autoTotalMs), browser_ext.test.ts (waitMs overrides the long default).
