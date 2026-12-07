---
title: Attached tabs must be kept painting while an agent works on them
author: Heng
date: 2026-12-07
branch: v1015-canvas
id: l-667e5207
scope: repo
status: active
src: agent
touches:
  - "aux/packages/browser-ext/src/debugger_driver.ts#DebuggerTabDriver"
---

Decided: DebuggerTabDriver.keepLive turns on CDP Emulation.setFocusEmulationEnabled for an attached tab on every agent snapshot/act and turns it off keepLiveMs (2 min) after the last one. Why: Chrome paints no background tab (rAF stops, Page.startScreencast goes silent; measured 0 rAF / 2-3 frames per 2 s hidden vs ~110 with focus emulation), and the owner watches the Kheira page in the same browser, so the Operate canvas showed the right pane with a frozen picture (Ryzen Test M2, 7 Dec) and God's Eye View did not even draw its map. Ruled out: wrong pane on the canvas (canvas-state main slot was the agent's x- pane), frame route errors, Target.activateTarget/chrome.tabs.update (would steal the owner's screen). Watch out: never fail an agent act because focus emulation is refused; clear the timer in cleanupTab; shot() must still not touch the page (D84).
