---
title: "D59 D60 D61: minion Watch/Learn on browser_ext tabs and R94/D61 button highlights"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_fcb959a8
id: l-66723fcc
scope: repo
status: active
replaces: l-414c9dfd
src: agent
touches:
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/minion-operate.css
---

Decided: In aux/packages/mission/static/minion-operate.mjs, getPane() now returns browser_ext panes with source: "browser_ext" instead of null, and pane-picker change refreshes learnHandle. In aux/packages/mission/static/learn.mjs, when pane.source === "browser_ext", start/poll/stop/cancel and refreshApiStatus route through /mission/api/browser/learn/{status,rec/start,api/start,rec/stop,api/stop} using pane_id (http.ts already accepts pane_id without an add-on token for same-origin page requests), while local panes keep /mission/api/learn/*. For D61 in learn.mjs render(), Watch/Learn now uses btn btn-small learn-toggle (matching Open app) and gets btn-primary whenever st.open || live (keeping learn-live and aria-pressed="true" only while live) so both overlord and minion pages highlight Watch/Learn when open or recording. In aux/packages/mission/static/minion-operate.css (@media max-width: 899px), .canvas-bar and .canvas-controls wrap like operate.css. Ruled out: keeping btn sm on learn-toggle or leaving Watch/Learn unhighlighted when st.open && !live (D61). Watch out: browser_ext startRec still requires Apprentice mode (advisor) and owner approval in wire_learn.ts.
