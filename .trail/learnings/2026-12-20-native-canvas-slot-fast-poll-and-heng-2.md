---
title: "Native canvas slot: fast poll and act overlay ride on the frame answer, now wired end to end"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_f3820544
cost: { minutes: 1, tokens: 2828 }
id: l-8a81360a
scope: repo
status: active
replaces: l-45511025
src: agent
touches:
  - aux/packages/aux-node/src/pane_route.ts
  - aux/packages/pane/src/desktop/node.ts
  - aux/packages/mission/src/canvasstate/minion_panes.ts
  - aux/packages/mission/static/canvas-view.mjs
---

## Decided (v1.4.0 cu9)
The canvas learns that Kheira is acting from the frame answer itself, not from a second channel.
- pane/src/desktop/node.ts NodeDesktop.shot() adds act {verb,label,at,age_ms,x/y or box as 0..1 shares of the window,win_w/win_h,app} while DesktopDriver.lastAct(handle) is under ACT_RECENT_MS (5 s); the window size comes from one UIA snapshot (maxNodes 1) per act, cached by act.at, else from an unscaled picture.
- aux-node/src/pane_route.ts captureDesktop() (the real frame path for desktop panes, local and minion) returns JSON.stringify({image, act}) when shot().act is set, else the plain 'data:image/jpeg;base64,' URL. PaneOpDesktop.shot's type carries act?: unknown. The SHOT_MAX_CHARS rule applies to the jpeg (the act is a few hundred chars on top).
- mission/src/canvasstate/minion_panes.ts frameOf() accepts a plain data URL (web pane, older machine) or JSON {image, act}, keeps act only for desktop:<id> panes and cleans it (cleanAct); FRESH_MS is 200 so a 4/s view is not served a cached frame.
- mission/static/canvas-view.mjs createShotView re-arms its interval: 2 s idle, FAST_SMALL_MS 250 under 2 M window pixels, FAST_LARGE_MS 500 above or unknown (cu1-diagnose E7: Notepad 165 ms, Excel 333 ms, Earth up to 499 ms median per Shot), never two requests in flight (a slow frame drops ticks, no queue). Ring + label (actLine: 'Kheira clicked Save') for ACT_SHOWN_MS 2 s from first sight, badge 'Kheira is using X' while acting; elements made by makeShotOverlay with inline styles and pointer-events none. Age uses the machine's own age_ms, never the page clock vs machine clock.

## Tried and ruled out
Changing panes.ts desktopShotRpc or missions.ts nodeFindingPane: neither feeds GET minion-panes/frame (desktopShotRpc is the vision tool; nodeFindingPane is the watch step). Embedding the act inside the data URL: breaks the vision tool's base64.

## Watch out
- Agent Chat's pane_act screenshot of a desktop pane goes through the same runPaneOp, so within 5 s of an act its text is JSON {image, act}, not a bare data URL. Any code that reads that text must accept both shapes, as frameOf does.
- mission/src/kanban/fakedom.ts FakeElement has no .style: makeShotOverlay must guard styling or the mission test run hangs on Ryzen.
- Not verified on a real machine: the helper's root rect at maxNodes 1 and the fps reached on Ryzen (checked against the fake UIA layer only).
