---
title: Open app takes a full command line (R98)
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_eb0e8a16
cost: { minutes: 3, tokens: 73544 }
id: l-3e044a4f
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/launch.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/helper.ts
---

Decided: launch.ts accepts a second form beside the plain name: a quoted or unquoted absolute path to a .exe (drive letter or share) plus arguments, split by Windows quoting rules (splitCommandLine) into DesktopLaunchTarget {path,args}; launchRequest sends it to the helper as exe=<full path> + args[] (types.ts UiaLaunchRequest is not ours to edit, so DesktopLaunchRequest extends it in launch.ts and helper.ts launch() takes args). The helper (uia-helper.ps1 LaunchApp) tells a command line from a built-in by the drive/share prefix, re-checks the refused file names and .exe, requotes args (ArgQuote), starts with Start-Process -ArgumentList (never elevated), and takes the NEW top-level window by rank: started pid, then a child of it (msedge_proxy.exe hands off to msedge.exe and exits), then process name, then any new window. Ruled out: an allow-list or approval (owner asked open mode); refusing | & in arguments (no shell is involved, they are plain argv). Watch out: helper.test.ts now allows exactly one -ArgumentList in LaunchApp (the command line branch); the 300 character limit covers the whole line; the old test that refused C:\\Windows\\notepad.exe as a path is gone. The .ps1 cannot run here: parse-checked with pwsh only, unverified on Windows.
