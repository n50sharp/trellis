---
title: "R103: Open app and pane_open default to Trellis browser"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_386c00c3
id: l-46f2261e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/openapp/auto.ts
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
---

Decided: open-app.mjs starts with Open in my real browser unticked and always sends real_browser true or false; browserMode in aux/packages/mission/src/openapp/auto.ts maps only true to real and everything else (false or absent) to own, so service.ts, minion.ts, and minion_pages.ts open Trellis's own browser with no note when absent; browser_ext.ts panes(base).open opens real_browser only when real_browser === true while keeping D65 trellisOnly. Ruled out: dropping the hasExt check in service.ts and minion.ts, because machines with no browser extension service must still omit opened_in for older callers. Watch out: two non-owned test files (aux/packages/mission/static/operate.test.mjs:845 and aux/packages/aux-node/src/wire_ui_minion.test.ts:780,817) still assert pre-R103 defaults (no real_browser in POST body, and absent real_browser opening real_browser).
