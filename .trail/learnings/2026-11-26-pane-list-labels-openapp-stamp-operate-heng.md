---
title: "pane_list labels, openapp stamp, operate canvas context"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_ae02869e
id: l-e74242a8
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/openapp/minion.test.ts
  - aux/packages/mission/src/openapp/minion.ts
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/tools/src/pane.test.ts
  - aux/packages/tools/src/pane.ts
---

paneTools/pane_list in aux/packages/tools/src/pane.ts normalizes pane_id, title, url, source (owner_open_app|mission_task), opened_by, opened_at, and in_canvas (main|second|none) from PaneView or stamp so agents can identify owner-opened panes. createOpenAppMinion in aux/packages/mission/src/openapp/minion.ts stamps title, url, and source on panes.open and surfaces them in open_app_result. mountOperate in aux/packages/mission/static/operate.mjs attaches context:{main_canvas,second_canvas} to every POST /mission/api/assist turn via makeAssistFetch and getCanvasContext without modifying unowned assist-panel.mjs. formatCanvasContext and createOperateContext in aux/packages/mission/src/assist/context.ts format 'the app on screen is ...' for the assist prompt.
