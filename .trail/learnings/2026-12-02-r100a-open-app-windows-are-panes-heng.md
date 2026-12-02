---
title: "R100a: Open app windows are panes with a picture, seen through the node desktop"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_35e001d5
cost: { minutes: 15, tokens: 273593 }
id: l-3a0eb59b
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/panes.test.ts
  - aux/packages/mission/src/openapp/minion.test.ts
  - aux/packages/tools/src/app_op.test.ts
  - aux/packages/tools/src/app_op.ts
  - aux/packages/tools/src/vision.test.ts
  - aux/packages/tools/src/vision.ts
  - aux/packages/aux-node/src/pane_route.test.ts
  - aux/packages/aux-node/src/pane_route.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/pane/src/desktop/fake.ts
---

Decided: NodeDesktop (pane/src/desktop/node.ts) keeps the windows its launch() started (pane id desktop:<handle>, row {title, app desktop:<typed name>, source desktop, window_query, opened_at}); panes() looks at the desktop once and drops windows that are gone (handle and pid must both match, so a reused handle is not mistaken), known() is the sync cached view for the sync controller list and starts a new look when older than 2 s; a windows() failure keeps the rows (not seeing is not gone). Registration lives in launch() so the fleet minion, the main machine and the minion page all get it with no change in mission/openapp/minion.ts (startDesktopApp's window_query is the same rule, tested equal). Picture: helper op 'capture' {handle,maxW,quality} -> {jpeg base64,w,h} (uia-helper.ps1 Shot: PrintWindow flag 2, CopyFromScreen of the rect when it returns 0, at most 1280 wide, JPEG 70, read only: IsIconic is reported, never restored; no SendKeys/focus). Only windows Open app started can be pictured (shot() refuses any other handle), so the owner's other windows are never captured. Where it shows: aux-node pane_route.ts runPaneOp list merges fresh desktop rows (drops the controller's cached desktop: rows first) and screenshot answers data:image/jpeg stepping down 960/720/560/420 px until it fits SHOT_MAX_CHARS (the fleet refuses more; 1280/70 is too big for it); panes.ts withDesktopPanes adds the rows (with lease and stamp.source owner_open_app, which the agent's pane_list needs) to the controller list the socket and the minion page read; pane.act {kind screenshot} on a desktop:<id> and {kind desktop, action shot, pane_id} both answer {ok, screenshot:{media_type,base64},w,h} (desktopShotRpc). Agent side: vision_analyze already sent pane ids to host.act {kind screenshot} (agent-runtime loop.ts), so the node-side answer was enough and loop.ts / pane-host.ts were NOT edited (not owned); vision.ts only tags the answer as untrusted app content and words the not-found error for desktop ids. Ruled out: a new pane.desktop core method (pane.act carries any kind; the core only checks pane_id is non-empty); listing every window of the owner (privacy); restoring a minimised window (changes the owner's screen, so it is an error telling the owner to restore it); a vision backend method desktopShot (nothing would call it). Watch out: (1) NOT RUN on real Windows: the PowerShell was parse-checked with pwsh's Parser in helper.test.ts (skips when pwsh is absent) and the op is only exercised through FakeUia and a stand-in socket helper, so PrintWindow/System.Drawing behaviour on Edge/Chromium, UWP frames (Calculator), DPI scaling (GetWindowRect vs physical pixels) and a SYSTEM-launched helper are unverified; (2) a helper started before this version answers 'unknown method capture', which the client turns into uia_not_supported 'needs the newer helper', so a running helper must be restarted after the upgrade; (3) the picture is not redacted (the screen shows the owner's title and tabs, unlike desktop_snapshot); it is limited to windows the owner started with Open app and the answer is tagged untrusted; the trust gate is unchanged and a screenshot is not gated, like a pane screenshot; (4) tools/src/pane.ts maps any source other than browser_ext/owner_open_app to mission_task in the agent's pane_list, so desktop rows carry stamp.source owner_open_app; (5) minion page rows go through wire_ui_minion.ts paneOpener, which labels source desktop as opened_by 'mission' - the page side is card R100b; (6) pane_route.ts now imports panes.ts for nodeDesktop(), so tests of pane_route load the whole pane service module.
