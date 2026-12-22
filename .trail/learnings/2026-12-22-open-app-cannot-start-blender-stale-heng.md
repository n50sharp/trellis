---
title: "open-app cannot start Blender: stale Start list in the owner's session, and unquoted paths with spaces are cut"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_0a2d5aab
cost: { minutes: 29, tokens: 265189 }
id: l-75fc8d1a
scope: repo
status: active
src: agent
touches:
  - docs/v1.4.0/cu28/A1-ssh-session-startapps.txt
  - docs/v1.4.0/cu28/A2-interactive-session-startapps.txt
  - docs/v1.4.0/cu28/A3-interactive-session-startapps-after-blender-runs.txt
  - docs/v1.4.0/cu28/B1-helper-process.txt
  - docs/v1.4.0/cu28/B2-poll-blender-plain.txt
  - docs/v1.4.0/cu28/C1-explorer-processes.txt
  - docs/v1.4.0/cu28/C2-windows-before.txt
  - docs/v1.4.0/cu28/C3-explorer-processes-after-dismiss.txt
  - docs/v1.4.0/cu28/C4-windows-after-dismiss.txt
  - docs/v1.4.0/cu28/C5-windows-right-after-blender-plain.txt
---

Decided (cu28 diagnosis, no product file changed; docs/v1.4.0/cu28-open-app-names-diagnose.md). PROVEN on Ryzen 22 Dec: the helper's app list is Get-StartApps run by the helper in the owner's session 1 (uia-helper.ps1:898 'apps'); in that session Windows still lists uninstalled 'Blender 3.5' and lacks installed 'Blender 5.3', while the same command over ssh (session 0) is right. So launch.ts search() (:166-185) maps 'Blender' (starts-with) to the 3.5 AppID, LaunchApp (uia-helper.ps1:637-641) runs explorer.exe shell:AppsFolder with it, nothing starts, and the helper reports uia_no_window with 'may be asking for administrator rights' (wrong). Second cause: splitCommandLine (launch.ts:73-108) cuts an UNQUOTED path at the first space, so C:/Program Files/.../blender.exe answers 'must be a .exe file'; the QUOTED path opens Blender 5.3.1 (200). Tried and ruled out: a different user or Start menu folder (same user, same disk, only the session differs); the helper being older (installed helper sha256 equals the branch's). Watch out: launch.test.ts only uses hand-written, always-correct app lists and its path test says 'unquoted path without spaces', so neither case had a test; exe names (blender.exe, excel.exe) are only searched as Start menu names and App Paths is read nowhere; a quoted calc.exe path starts CalculatorApp but answers no_window (cause is a guess: empty title hint, uia-helper.ps1:655-661). NOT PROVEN: why session 1's Windows list is stale (guess: shell cache never refreshed; would be proven by a sign-out/in, which needs the owner's yes) and whether plain 'Blender' works after that. The 'Problem with Shortcut' dialog (explorer-owned, never matched by the helper) appeared for four earlier runs and for none of my three: not known why. Not done: any fix; the proposed fix card cu29 and the live checklist nf01-nf34 are in the findings file, owner decides.
