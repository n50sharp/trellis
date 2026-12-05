---
title: "D105: after a node restart a quiet add-on tab is asked for a picture, and the add-on restarts its screencasts"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_777a4c26
cost: { minutes: 14, tokens: 163067 }
id: l-6ee147ae
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext_d105.test.ts
  - aux/packages/aux-node/src/panes_d92.test.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/src/session_client.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/pane/src/live/publish.ts
---

Decided: two layers, because the exact cause on effibit01 could not be seen (no remote access allowed). (1) Node: aux-node/src/browser_ext.ts createBrowserExt has a quiet-tab check (liveQuietMs 2.5 s, liveCheckMs 1 s): a tab with no picture for that long is asked of the add-on for a one-off picture (service.shot, the D84 path that re-encodes the add-on's newest screencast frame, never draws the tab again) and that goes out through the same deliver() as a screencast frame, so the page stream and live.publish to the core (which assigns seq, so last_seq grows) both move again. After one ask the next ask waits 4x as long (10 s), so a page that truly did not change costs a small picture every 10 s. The check needs the add-on's 'shot' cap; an older add-on is left as before (D34). (2) Add-on: browser-ext/src/session_client.ts onConnected runs after hello and tab_attached on every connect; background.ts uses it to call DebuggerTabDriver.resumeLive (debugger_driver.ts), which stops and starts the screencast of each attached tab (Chrome paints a fresh frame for a new screencast) and forgets lastFrameAt and a stuck 'shrinking' flag. Ruled out: changing the Go core or the D92 page-canvas path (panes.ts connectLive, localFrame), a node-to-add-on 'resume' message (old add-ons would ignore it, and the add-on reconnects on its own anyway), and re-attaching the tab (would lose refs and the owner's attach). Not done: re-adopting tabs after a Manifest V3 service-worker restart (driver.attached is memory only; chrome.debugger.getTargets could rebuild it) - suspected as another way to get 'attached but silent', not proven. Watch out: the node's own frame gap is 500 ms (service.ts FRAME_MIN_GAP_MS), so liveQuietMs must stay well above it or a healthy tab gets asked for pictures it does not need (test browser_ext_d105.test.ts uses 1500 for that case). The check timer is stopped by service.close() (wrapped in createBrowserExt). Tests: aux-node/src/browser_ext_d105.test.ts (real minion page server restarted on one state folder, add-on over a real WebSocket that sends no frame by itself), browser-ext/src/resume_live_d105.test.ts.
