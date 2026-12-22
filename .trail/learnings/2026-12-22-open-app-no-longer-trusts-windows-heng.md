---
title: "open-app no longer trusts Windows' own Start list alone"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_d206772f
cost: { minutes: 1, tokens: 4840 }
id: l-61743ea0
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
---

## Decided
- The helper's `apps` answer is now StartAppsList (aux/packages/pane/src/desktop/helper/uia-helper.ps1): Get-StartApps minus entries whose program file is gone (AppIdProgram reads the program from the AppID itself: a full path, or a FOLDERID GUID from $script:knownFolders plus the rest), then the Start menu shortcut files of %APPDATA% and %ProgramData% (ShortcutApps, read with WScript.Shell CreateShortcut, not through shell:AppsFolder) and App Paths keys HKCU then HKLM (AppPathsApps), added only for names the list does not have yet. Why: cu28 B1/V1-V3, in the owner's session Get-StartApps kept uninstalled Blender 3.5 and missed installed 5.3.
- Shortcut and App Paths entries carry the program's FULL PATH as appId. launch.ts search() starts any entry whose appId matches ABS_PATH as a program path ({exe, args: [], title}), never via explorer shell:AppsFolder, because cu28 B6 showed even the correct AppID fails in a stale shell. helper.ts apps() strips every field but name/appId and is not in cu29's owns, so the full path in appId is the only channel.
- App Paths entries are named by their exe (`excel.exe`); launch.ts `exeNamed` keeps them out of the plain-word tiers and out of "Closest", so `earth` or `exc` do not become ambiguous. After the name tiers: exact program-file match (typed with or without .exe), then for a typed .exe a program file that starts with the name plus a separator (blender.exe -> blender-launcher.exe; word.exe is NOT wordpad.exe). The Start menu entry wins over an App Paths entry of the same file.
- classifyCommandLine: an unquoted line ending in .exe whose first split piece is not .exe is one path (C:\Program Files\...\blender.exe); `C:\Tools\app.exe other.exe` still splits.
- A path to a BUILTINS file (calc.exe) sends the built-in title, so the helper's title hint finds the ApplicationFrameHost window (cu28 V9). launchRequest now passes title for a path when set.
- LaunchApp: an AppID whose program is known gone is refused ("X is not installed on this machine: ...") before explorer is called; a new explorer.exe window after an AppID/Store start is reported with its title and Text words (WindowWords, defined outside the test harness cut so the harness fakes it); "administrator rights" only when TrellisUiaNative.Elevated($proc.Id) -eq 1. Default no-window text is now exactly "started, but no window appeared in 15 s".
## Tried and ruled out
- Adding a `program` field per list entry: dropped by helper.ts apps() (not owned).
- Resolving the AppID through Shell.Application ParseName to find stale entries: that is the stale shell cache itself.
## Watch out
- nf04 end to end says "Kheira found no app called Blender 3.5. Closest...: Blender 5.3", not the checklist's "is not installed" (the helper already dropped it); "is not installed" only shows when an older list hands LaunchApp the stale AppID.
- nf18 works for built-in stubs only (calc, notepad, ...); another Store app's stub path still has no title hint.
- Unknown FOLDERID GUIDs and Store ids are kept (cannot tell). Shortcuts with arguments (web apps) are left out of the added entries.
- In helper.test.ts PowerShell lives in String.raw templates: never write ${env:...} there (it is a JS interpolation); use [Environment]::SetEnvironmentVariable.
- NOT verified live: the shortcut target of Blender 5.3.lnk on Ryzen (assumed blender-launcher.exe), and the real UIA words of the "Problem with Shortcut" dialog. Live gate (orchestrator, after install): scripts/regress-desktop nf01 nf02 nf05 nf10 nf11 nf12 nf18.
