# cu29: open-app finds a program by name, exe name and full path, even when Windows' Start list is stale

Card t_d206772f. Code and tests only: nothing installed, no restart, Ryzen used only through `kheira-accept` (`ryzen-test.sh`), effibit01 never touched. Built on main `4367c10a` (after cu28).

## What changed, in plain words

| cu28 finding | What Kheira does now | Where |
|---|---|---|
| (1) The owner's Windows Start list is stale (old Blender 3.5 listed, Blender 5.3 missing) | The helper's apps list drops an entry whose program file is gone, and adds the Start menu shortcut files (per-user and all-users folders, read from disk) and the App Paths keys. Shortcut and App Paths entries carry the program's full path, and Kheira starts those as programs, not through Windows' list | `uia-helper.ps1` `StartAppsList`, `AppIdProgram`, `ShortcutApps`, `AppPathsApps`; `launch.ts` `search` |
| (1) Starting a gone program shows the "Problem with Shortcut" question | An AppID whose program is gone is refused before anything starts: "Blender 3.5 is not installed on this machine: its Start menu entry points at ..., which is gone" | `uia-helper.ps1` `LaunchApp` |
| (2) An unquoted full path with spaces is cut at the first space | `C:\Program Files\...\blender.exe` (backslash or slash, no quotes) is one program. Quoted paths and paths with arguments work as before | `launch.ts` `classifyCommandLine` |
| (3) Exe names are searched only as Start menu names | `blender.exe`, `blender-launcher.exe`, `blender-launcher`, `excel.exe`, `googleearth.exe` find the program a list entry starts (App Paths for excel.exe). `word.exe` is not `wordpad.exe` | `launch.ts` `search` (`programOf`, `exeNamed`) |
| (4) The path of a Store app's stub (calc.exe) starts the app but finds no window | A path to a built-in's file sends the built-in's window title (Calculator), so the window another program shows is found | `launch.ts` `classifyCommandLine`, `launchRequest` |
| V5: "it may be asking for administrator rights" said when nothing asked | A shell window that appears instead of the app is reported with its title and words, and nothing is answered. "administrator rights" is said only when Windows says the started program is elevated. Otherwise: "started, but no window appeared in 15 s" | `uia-helper.ps1` `LaunchApp`, `ShellSaid`, `WindowWords` |

## Checklist rows and their tests (cu28 "Live checklist")

| Row | Test (file: name) |
|---|---|
| nf01 nf02 | launch.test.ts `cu29 nf01 nf02`; helper.test.ts `cu29: nf01 nf02` (stale list), `cu29: nf01` (helper starts the program, answers the Blender window) |
| nf04 | launch.test.ts `cu29 nf04`; helper.test.ts `cu29: nf04` |
| nf05 nf06 | launch.test.ts `cu29 nf05 nf06`; helper.test.ts `cu29: nf05 nf06` |
| nf07 nf08 | launch.test.ts `cu29 nf07 nf08`; helper.test.ts `cu29: nf07 nf08` |
| nf10 nf11 | launch.test.ts `cu29 nf10 nf11`, `cu29 nf10: launchDesktopApp ...`; helper.test.ts `cu29: nf10 nf11` |
| nf18 | launch.test.ts `cu29 nf18`; helper.test.ts `cu29: nf18` |
| nf29 | launch.test.ts `cu29 nf29`; helper.test.ts `cu29: nf29` |
| nf34 | helper.test.ts `cu29: nf34` (two tests), `cu29: 'administrator rights' ...` |
| list itself | helper.test.ts `cu29: the apps list drops ...`, `cu29: an empty Windows list ...` |

The helper tests run the helper's real PowerShell code. Get-StartApps, the shortcut files, App Paths, the disk, processes and windows are faked. Their list then goes through `resolveDesktopApp` as the owner's typed text would.

## Runs (Ryzen, kheira-accept --filter @trellis/pane test)

- Red 1, `1270fe11` (tests only): 469 tests, 461 pass, 7 fail. 6 cu29 rows of launch.test.ts failed, and helper.test.ts did not load (my test text had a JS `${...}` in PowerShell). Log: `red-1-1270fe11-helper-test-did-not-load.log`.
- Red 2, `07dc4b51` (tests only, fixed): 568 tests, 538 pass, 28 fail, 2 skipped. All 19 cu29 rows that need the fix failed: 6 in launch.test.ts, 13 in helper.test.ts. Also, 9 existing helper.test.ts tests failed only on the old "administrator rights" text (8 cu22 no-window tests and the R98 script-text test). Log: `red-2-07dc4b51.log`.
- Green 1, `822ada72` (the fix): 568 tests, 565 pass, 3 fail. All 3 were mistakes in my test text, not in the code. The fake Blender title had an em dash, which Windows PowerShell's stdin turns into `-`. One test expected the label of `...\BLENDER.EXE` in lower case, but a path's label keeps the typed case. Log: `green-1-822ada72-three-test-text-mistakes.log`.
- **Green 2, `d7172496`**: `accept-ok`, rc=0, 568 tests, 566 pass, 0 fail, 2 skipped (`the helper script parses clean in PowerShell (skipped where pwsh is not installed)`, `real-browser smoke test over CDP pipe`). All 21 cu29 tests pass. Log: `green-2-d7172496.log`. The PowerShell parse test is skipped on Ryzen; I parsed `uia-helper.ps1` with pwsh locally: 0 parse errors.

## VERIFIED and GUESS

- VERIFIED by the tests above: every row in the table, run red on main and green after.
- VERIFIED by cu28 (not re-run here): Windows' list is stale in the owner's session; the quoted Blender path opens Blender.
- GUESS, not checked live: the target of `Blender 5.3.lnk` on Ryzen is `...\Blender 5.3\blender-launcher.exe` (cu28 shows the session-0 AppID points there). The "Problem with Shortcut" words are read as UIA Text elements.
- GUESS: the FOLDERID GUIDs in `$script:knownFolders` are the knownfolders.h values (written from memory). An AppID with a GUID not in the table is kept as before, so a wrong GUID only means a stale entry is not dropped.
- NOT DONE: the live gate (orchestrator, after an install with the owner's yes): scripts/regress-desktop apps checks nf01 nf02 nf05 nf10 nf11 nf12 nf18 on Ryzen.

## Differences from the checklist "Expected" column

- nf04: end to end the owner reads "Kheira found no app called Blender 3.5. Closest in the Start menu: Blender 5.3, ...", not "Blender 3.5 is not installed on this machine". The helper has already dropped the stale entry. The "is not installed" text shows only when an older list hands the helper the stale ID. Nothing starts either way.
- nf18: fixed for the built-ins (calc, notepad, mspaint, ...). Another Store app's stub path still gets no title hint.
- nf05: `blender.exe` starts `blender-launcher.exe` (the program the Start entry names), which opens Blender (cu28 l02).
