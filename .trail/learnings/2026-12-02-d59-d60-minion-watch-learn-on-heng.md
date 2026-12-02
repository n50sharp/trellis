---
title: "D59 D60: minion Watch/Learn on browser_ext tabs and R94 header parity"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_fcb959a8
id: l-414c9dfd
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/minion-operate.css
---

Decided: In aux/packages/mission/static/minion-operate.mjs, getPane() now returns browser_ext panes with source: "browser_ext" instead of null, and pane-picker change refreshes learnHandle. In aux/packages/mission/static/learn.mjs, when pane.source === "browser_ext", start/poll/stop/cancel and refreshApiStatus route through /mission/api/browser/learn/{status,rec/start,api/start,rec/stop,api/stop} using pane_id (http.ts already accepts pane_id without an add-on token for same-origin page requests), while local panes keep /mission/api/learn/*. In aux/packages/mission/static/minion-operate.css (@media max-width: 899px), .canvas-bar and .canvas-controls wrap like operate.css. Ruled out: highlighting Watch/Learn with btn-primary when st.open && !live, because R94 tests explicitly require Watch/Learn to be plain after Stop/end even while the review card is open. Watch out: browser_ext startRec still requires Apprentice mode (advisor) and owner approval in wire_learn.ts.
