---
title: "Native canvas slot: fast poll and act overlay ride on the frame answer"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_f3820544
cost: { minutes: 18, tokens: 200760 }
id: l-45511025
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/canvasstate/minion_panes.test.ts
  - aux/packages/mission/static/canvas-view.test.mjs
  - aux/packages/pane/src/desktop/node.test.ts
  - aux/packages/mission/static/canvas-view.mjs
---

Decided (v1.4.0 cu9): the canvas learns that Kheira is acting from the frame answer itself, not from a second channel. pane/src/desktop/node.ts NodeDesktop.shot() adds act {verb,label,at,age_ms,x/y or box as 0..1 shares of the window,win_w/win_h,app} when DesktopDriver.lastAct(handle) is under ACT_RECENT_MS (5 s); the window size comes from one UIA snapshot (maxNodes 1) per act, cached by act.at, else from an unscaled picture. mission/src/canvasstate/minion_panes.ts frameOf() accepts a plain data URL (web pane, older machine) or JSON {image, act}, keeps act only for desktop:<id> panes and cleans it (cleanAct); FRESH_MS went 400 -> 200 so a 4/s view is not served a cached frame. mission/static/canvas-view.mjs createShotView re-arms its interval: 2 s idle, FAST_SMALL_MS 250 under 2 M window pixels, FAST_LARGE_MS 500 above or unknown (cu1-diagnose E7: Notepad 165 ms, Excel 333 ms, Earth up to 499 ms median per Shot), never two requests in flight (a slow frame drops ticks, no queue). Ring + label (actLine: 'Kheira clicked Save') for ACT_SHOWN_MS 2 s from first sight, badge 'Kheira is using X' while acting; elements made by makeShotOverlay with inline styles and pointer-events none (operate.html/operate.css are not owned by cu9). Age uses the machine's own age_ms, never the page clock vs machine clock.
Ruled out: changing panes.ts desktopShotRpc or missions.ts nodeFindingPane: neither feeds GET minion-panes/frame (desktopShotRpc is the vision tool; nodeFindingPane is the watch step). Embedding the act in the data URL: hack, breaks the vision tool's base64.
Watch out / NOT DONE: aux-node/src/pane_route.ts captureDesktop() is the real frame path for desktop panes (local and minion) and still returns only 'data:image/jpeg;base64,'+jpeg, dropping act. Until it returns JSON.stringify({image, act}) when shot().act is set (and PaneOpDesktop.shot's type gains act?), the canvas never sees an act on a real machine: no fast poll, no ring, no badge. That file was outside cu9's owns. The helper's root rect at maxNodes 1 and the fps reached on Ryzen are UNVERIFIED on a real machine (fake layer only).
