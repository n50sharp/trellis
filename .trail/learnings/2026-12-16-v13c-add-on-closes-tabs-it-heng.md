---
title: "V13C add-on closes tabs it opened, only detaches owner tabs"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_7ed7d4f0
id: l-0a5c1c4a
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/src/open_tab.ts
---

Decided: track Kheira-opened tabs in DebuggerTabDriver.opened (Set<number> in aux/packages/browser-ext/src/debugger_driver.ts) via markOpened(tabId) called in openRealTab (aux/packages/browser-ext/src/open_tab.ts) after attachTab succeeds. On node release (background.ts onDetachTab -> driver.releaseTab), read-and-delete opened.delete(tabId) BEFORE detachTab so cleanupTab does not erase the flag early, detach the debugger, and call chrome.tabs.remove(tabId) only when wasOpened was true (catching errors if the tab is already gone). Ruled out: adding a new protocol message type or option in mission/src/browserext/service.ts (not in card owns: and unnecessary because panes.close -> service.releasePane already sends detach_tab, while owner-triggered detach in background.ts calls driver.detachTab directly). Also ruled out marking tabs in attachExistingTab or attachAppWindow, which attach pre-existing tabs/windows rather than creating tabs. Watch out for: (1) manual detach (driver.detachTab with user_detached) and chrome.tabs.onRemoved both clear opened so a user-detached tab that is later re-attached by the owner is never closed by Kheira; (2) manifest.json already included the tabs permission, so no new permission was added and no Edge permission prompt will appear on update.
