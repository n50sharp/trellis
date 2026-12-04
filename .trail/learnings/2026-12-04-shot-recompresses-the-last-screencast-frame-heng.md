---
title: "shot() recompresses the last screencast frame, never captures the page"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_00128b75
cost: { minutes: 2, tokens: 56135 }
id: l-dca22631
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/static/manifest.json
  - aux/packages/browser-ext/test/shot.test.ts
---

Decided: DebuggerTabDriver.shot() (aux/packages/browser-ext/src/debugger_driver.ts) answers the overlord's picture from the newest Page.screencastFrame, re-encoded in the add-on by recompressJpeg (OffscreenCanvas, JPEG at the asked quality, lowers quality then size until <=100000 chars). It returns the frame's own deviceWidth/deviceHeight, so the size is the tab's size. No frame yet: waits for the next one (shotWaitMs, 3 s) then errors 'no picture yet'. handleScreencastFrame stores the frame BEFORE the 500 ms live throttle so shot() always has the newest. Ruled out: Page.captureScreenshot with clip.scale (D36) - Chrome redraws the real tab at the scaled size, so the tab refreshed and live frames flipped 1252x846 <-> 1184x800 whenever the overlord page was open (D81/D82/D84). Watch out: never add any CDP call (captureScreenshot, getLayoutMetrics, emulation) to shot(); test/shot.test.ts asserts none. recompressJpeg falls back to the raw frame when OffscreenCanvas is missing (node tests inject recompress). Manifest bumped to 1.0.4.
