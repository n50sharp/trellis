---
title: R81 start desktop apps by name via the helper
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_33ae67d9
cost: { minutes: 6, tokens: 120922 }
id: l-cc9725cc
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper.test.ts
  - aux/packages/pane/src/desktop/helper.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/fake.ts
  - aux/packages/pane/src/desktop/launch.test.ts
  - aux/packages/pane/src/desktop/launch.ts
  - aux/packages/pane/src/desktop/types.ts
---

Decided: a desktop app is started only by the user-session helper (uia-helper.ps1 'apps' and 'launch', LaunchApp), never by aux, because aux/trellisd are SYSTEM in session 0 (empty desktop). What may be started is decided in pane/src/desktop/launch.ts (resolveDesktopApp, launchDesktopApp): plain name only, fixed built-ins (notepad, calc, mspaint, explorer, charmap, snippingtool), else the Start menu list (exact, one unique starts-with, one unique contains), shells/system tools always refused (also when a short name resolves to one, e.g. 'manager' -> Task Manager). The helper re-checks the same refusals. Launch is a helper request: UiaLayer.apps()/launch() optional, UiaHelperClient implements, FakeUia has startApps and launchable. createNodeDesktop gives NodeDesktop.launch only when desktopSupported(platform). Tried and ruled out: Start-Process -ArgumentList for explorer.exe shell:AppsFolder (card forbids an argument list; the helper uses the call operator with one string, and the test greps LaunchApp for RunAs and -ArgumentList); matching the new window by pid only (a UWP app such as Calculator is shown by ApplicationFrameHost, so the helper ranks pid, then title hint, then process name). Watch out: PowerShell unrolls a one-item array, so 'apps' returns ,@(...) and UiaHelperClient.apps() also accepts a single object; launch request timeout is 40 s (helper waits 15 s); a single-instance app that already has a window gives no NEW window and reports uia_no_window; Start menu dedupe is by AppID, so two names with one AppID keep the first. Not run on a real Windows box (no ssh to effibit01 by card); pwsh only parse-checked uia-helper.ps1.
