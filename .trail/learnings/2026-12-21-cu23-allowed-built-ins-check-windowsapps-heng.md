---
title: "cu23: allowed built-ins check WindowsApps and Store app id"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_cd9a7cbc
id: l-1eeed152
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - docs/v1.4.0/cu20/paint-lookup-check.txt
  - aux/packages/pane/src/desktop/helper.test.ts
---

Decided: Keep launch.ts unchanged and add $script:launchBuiltins at aux/packages/pane/src/desktop/helper/uia-helper.ps1:546-553 (matching the 6 lower-cased exe names in launch.ts BUILTINS, only mspaint.exe has verified Store id Microsoft.Paint_8wekyb3d8bbwe!App from docs/v1.4.0/cu20/paint-lookup-check.txt). In LaunchApp (uia-helper.ps1:596-636), after System32 and SystemRoot miss, only names in $script:launchBuiltins check %LOCALAPPDATA%\Microsoft\WindowsApps\<exe> (with -PathType Leaf, only when $env:LOCALAPPDATA is set) and, if absent there and a Store id is set, launch via explorer.exe shell:AppsFolder\<id>; LaunchRefused (uia-helper.ps1:543,556) runs before the lookup and stays refused even if present in WindowsApps. Drift between launch.ts BUILTINS and $script:launchBuiltins is locked by a unit test in aux/packages/pane/src/desktop/helper.test.ts. Ruled out: putting guessed Store app ids for notepad/calc/explorer/charmap/snippingtool (left empty until verified); adding a storeAppId field to UiaLaunchRequest (types.ts and helper.ts are outside owns and launch.test.ts asserts built-ins have appId undefined). Watch out: live Paint open-app on Ryzen is NOT DONE (needs a later install on Cheng's yes); Test-Path -PathType Leaf and Start-Process on the real Windows 11 0-byte execution alias reparse point are unverified until that live check. Separate note: $script:launchRefused (uia-helper.ps1:543) has powershell_ise, conhost, bash, wsl which launch.ts REFUSED lacks (not changed here, helper still refuses them).
