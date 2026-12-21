---
title: "Opening a one-copy app again answers the window it already has, matched by program file; Excel's start-up window is never the answer"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_92a03b42
cost: { minutes: 1, tokens: 4032 }
id: l-958e8afd
scope: repo
status: active
src: agent
touches:
  - "aux/packages/pane/src/desktop/helper/uia-helper.ps1#LaunchApp"
  - "aux/packages/pane/src/desktop/node.ts#createNodeDesktop"
  - aux/packages/pane/src/desktop/helper.test.ts
---

Decided (v1.4.0 cu22, owner's B2 of 21 Dec): in aux/packages/pane/src/desktop/helper/uia-helper.ps1, LaunchApp answers the window a one-copy app already has, with `reused: true`, when 6 s passed with no new window. Which window is the app's own is decided by its program FILE, not its title: ProgramOf (Get-Process Path) must equal the started file, and OwnerSid must be the helper's own user. StartMenuProgram gets that file from the Start menu entry (Shell.Application, System.Link.TargetParsingPath), because Excel's AppID is Microsoft.Office.EXCEL.EXE.15, not a path; read on Ryzen 21 Dec it gave EXCEL.EXE, googleearth.exe, WINWORD.EXE, and nothing for Store apps. Excel: IsStartupWindow ('Opening - X') is never the answer, the real window is found by the start-up window's process id; any other new window must stay 1.2 s before it is answered, so every open takes 1.2 s longer. The cap is 20 s because the overlord gives up on open-app at 30 s (openAppTimeoutMs, wire_ui_overlord.ts) and about 7 s go before and around the wait. node.ts createNodeDesktop keeps opened_at of a reused row.

Ruled out: reuse when the start passes arguments (startRealBrowser in aux-node/src/browser_ext.ts starts Edge with a web address): the owner's private browser window would become a Kheira pane that can be pictured; it still reports uia_no_window, which that caller counts as started. Same for a Start menu entry with arguments (javaw.exe, web apps: one program file, many apps). Matching by title or process name: a browser tab called 'Google Earth Pro' would fit. A longer list of start-up titles: only 'Opening - Excel' was ever seen.

Watch out: this replaces one sentence of the R81 learning of 1 Dec ('a single-instance app that already has a window ... reports uia_no_window'); the rest of it holds. NOT covered: Store apps (no program file to compare, Notepad, Calculator and Paint among them), a shortcut whose program is a launcher that starts another file, a running app Kheira may not read (administrator). An Office in another language names its start-up window differently, then only the 1.2 s rule applies. The open-app HTTP answer does not carry `reused` (startDesktopApp in mission/src/openapp/minion.ts builds it field by field). A reused window may be one the owner opened, so a close verb (cu24) must not close it unasked. helper.test.ts runs the real LaunchApp text in Windows PowerShell 5.1 from Ryzen's WSL with the process edge faked; it cuts the text between `$script:launchRefused = ` and `# R100a (v0.11.5)`, so new launch helpers go between those. Not yet run against the real Google Earth and Excel.
