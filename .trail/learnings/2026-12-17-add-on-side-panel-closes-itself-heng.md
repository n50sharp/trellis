---
title: Add-on side panel closes itself with window.close()
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_5eaf44e9
cost: { minutes: 15, tokens: 129453 }
id: l-199897ca
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/static/sidepanel.html
  - aux/packages/browser-ext/src/sidepanel_close.test.ts
  - aux/packages/browser-ext/src/background.ts
  - aux/packages/browser-ext/src/session_client.ts
---

## Decided
The add-on panel is Chrome's native side panel, so its X and Escape just call window.close() in the panel document (the close-panel-btn listener and the document keydown listener in aux/packages/browser-ext/src/sidepanel.ts). Attached tabs and the node session live in the service worker (background.ts), so a close detaches nothing and needs no message. Escape yields to defaultPrevented (the slash-command list), to the open Menu, to IME composing and to key repeat (a held Escape would close the Menu and then the panel).

## Tried and ruled out
window.close() worked first try in a real side panel on Chromium 151, so chrome.sidePanel.close() and setOptions({enabled:false}) were never needed. No background.ts change.

## Watch out
A new Escape consumer in the panel must call preventDefault() or it will also close the panel. An unsent draft in chat-input is lost on close. To check the real panel headless: chrome.sidePanel.open() via CDP Runtime.evaluate with userGesture from an extension page, and read open/closed from chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']}); headless does not paint the side panel target, so screenshot sidepanel.html in its own window (captureScreenshot times out now and then, retry). Script: docs/97-v131-addon-panel-close/drive.mjs in the mission folder.
Not done: not driven in Microsoft Edge.
