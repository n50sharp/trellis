# cu28: why open-app cannot open Blender, and every way a program is named

Card t_0a2d5aab. Diagnosis only: no product file was changed, nothing installed, no restart, no model call, no lock or unlock, effibit01 never contacted. Code read at `a01081ab` (main after cu27). Live runs: Ryzen, 22 Dec 2026, 10:48 to 11:05 (+08:00). Raw files: [cu28/](cu28/) (open-app replies in `cu28/raw/*.json`, helper tools in `cu28/tools/`). The owner's Windows user name, machine name and e-mail are replaced by `<user>`, `<machine>`, `<owner>`; window lists keep only the lines of the apps under test.

Setup, as the card allows. Orchestrator told on topic 27249 before (10:48, "starting the Ryzen run") and after (end of this card). Everything I changed on Ryzen: one transient scheduled task per window or session step (`cu28-*`, same trick as `scripts/regress-desktop/remote.sh uia`), each removed ([K1](cu28/K1-left-behind-check.txt): 0 tasks, 0 files, 0 test apps running); the test apps I opened were force-closed first and after (Blender [H0](cu28/H0-forceclose-baseline.txt), [H1](cu28/H1-forceclose-after-l01.txt), [H5](cu28/H5-forceclose-final.txt)); I answered **No** (never Yes) to the four leftover "Problem with Shortcut" dialogs ([E1](cu28/E1-dismiss-dialogs.txt)); and I closed one File Explorer "Documents" window that my own hand test opened ([K2](cu28/K2-close-documents-window.txt)). Kheira's installed helper is byte-identical to this branch's: sha256 `07e7f69f3aa50b15` on both ([L1](cu28/L1-installed-code-check.txt) and `sha256sum` of `uia-helper.ps1`).

## 1. Question

Cheng, 22 Dec: "for the computer use test instead of paint, can use blender" and "the unit tests are not well spec and don't capture basic stuff, like full path and name".

- Q1. Why does open-app 'Blender' answer 502 "started, but no window appeared in 15 s" with no Blender process?
- Q2. Why does 'Blender 5.3' answer "found no app called Blender 5.3. Closest: Blender 3.5, ..." when 3.5 is uninstalled?
- Q3. Why does the full path `C:/Program Files/.../blender.exe` answer "must be a .exe file"?
- Q4. Which of the ways an owner names a program work today, and which has a test that proves it?

## Evidence

Labels: **VERIFIED** = a run, a log line, a real reply or a test I read. **NOT KNOWN** = I looked and could not tell. **GUESS** = my reading, not shown by a run.

### A. The code, by naming form (read, no run)

Route: `service.ts:196-198` (empty name = 400) -> `minion.ts:52` `startDesktopApp` -> `node.ts:149` `launchDesktopApp` (`launch.ts:222`) -> helper `LaunchApp` (`uia-helper.ps1:596`). The list of Start menu apps comes from helper verb `apps`: `helper.ts:255-259` -> `uia-helper.ps1:898` `Get-StartApps | Sort-Object Name`, run by the helper process in the owner's session.

| # | The owner types | What the code does (file:line) | Unit test today |
|---|---|---|---|
| 1 | a plain name that is one of 9 built-ins (`notepad`, `calc`, `calculator`, `paint`, `mspaint`, `explorer`, `file explorer`, `charmap`, `snippingtool`), any case, `.exe` optional | `launch.ts:18-28`, `:134-141` (`norm` drops `.exe`); helper looks in System32, the Windows folder, the WindowsApps alias folder (`uia-helper.ps1:610-636`) | yes: `launch.test.ts:61` |
| 2 | the exact Start menu name | `launch.ts:166-185` tier 1 `name == typed` (case-insensitive); started as `explorer.exe shell:AppsFolder\<AppID>` (`uia-helper.ps1:637-641`) | yes, on a hand-written list: `launch.test.ts:76` |
| 3 | part of a Start menu name | tier 2 "starts with" then tier 3 "contains", only when exactly one app fits (`launch.ts:171-181`) | yes, hand-written list: `:76`, `:86` |
| 4 | a name with a version, `Blender 5.3` | no special case: it is only form 2. Typing MORE than the menu says (`Blender 5.3.1` against `Blender 5.3`) matches nothing, because the menu name must contain what was typed | no |
| 5 | an exe file name, `blender.exe`, `excel.exe` | only the 9 built-ins know `.exe`. Any other `x.exe` is searched as the literal text `x.exe` against Start menu NAMES (`launch.ts:166-175`), so it can never match a name like `Excel` | no (only `notepad.exe` is covered, `:63`) |
| 6 | a full path with no space in it, `C:\Windows\System32\notepad.exe` | `isCommandLine` (`:111`) -> `classifyCommandLine` (`:113-124`) -> helper `Start-Process` (`uia-helper.ps1:599-608`) | yes: `launch.test.ts:152-159` |
| 7 | a full path in double quotes, `"C:\Program Files\...\x.exe"` | same route; `splitCommandLine` (`:73-108`) keeps the quoted text as one piece | yes: `:144` (Edge line), `:157` |
| 8 | a full path WITH a space and NO quotes, `C:\Program Files\Blender Foundation\Blender 5.3\blender.exe` | `splitCommandLine` splits on the first space (`:96-99`), so the program is `C:\Program` and the rest are "arguments"; `:122` then fails: "A program to start must be a .exe file." | **no test**. The test title at `:152` says "an unquoted path without spaces": the case that fails was left out |
| 9 | a full path with forward slashes | `ABS_PATH` accepts `C:/` (`:52`); same split rule as 7/8 | no |
| 10 | a relative path or a name with `\`, `/`, `:` | `PLAIN_NAME` (`:15`, `:135`) refuses with "plain words only"; a quoted relative path is refused at `:117` | yes: `:41`, `:169` |
| 11 | an App Paths name (what Win+R accepts: `excel`, `winword`, `chrome`) | **not read anywhere**: `rg "App Paths"` over `aux/packages/pane/src` and `mission/src` finds nothing outside docs. `excel` works only because the Start menu entry is also called `Excel` | no |
| 12 | two apps fit | `launch.ts:181`: "More than one app fits X: a, b. Say which one." (up to 5 names) | yes: `:86` |
| 13 | no app fits | `launch.ts:177-180`: "found no app called X. Closest in the Start menu: ..." | yes: `:86` |
| 14 | a shell or system tool (`cmd`, `powershell`, `.bat`, ...) | `launch.ts:31-41`, refused by name, by file leaf, and by the Start menu entry found | yes: `:47`, `:161` |
| 15 | empty | `service.ts:198` 400; `launch.ts:128` | yes: `launch.test.ts:35`, `desktop.test.ts:96` |

Two things in this table decide the card. (a) Every unit test of forms 2, 3, 12, 13 runs on a hand-written list (`APPS` in `launch.test.ts`, names like `Slack`, `Wordpad`, `Acme Tool 3`). **VERIFIED: no test ever gives the resolver a list that is wrong about the machine** (an entry whose program is gone, or a program that is missing from the list), which is exactly the Blender case. (b) Full path and plain name work only in the shapes the existing tests happen to name; the shape Cheng means by "full path" (copy the path from Explorer, with spaces, no quotes) is form 8 and has no test.

### B. Live runs (Ryzen, 22 Dec)

**B1. Who runs the helper, and what its list is.**

- [B1](cu28/B1-helper-process.txt): `helper pid=47844 session=1 owner=<machine>\<user> started=10:12:11 ... -File "C:\ProgramData\Trellis\aux\a\node_modules\@trellis\pane\src\desktop\helper\uia-helper.ps1"`. **VERIFIED**: the helper runs as the owner in the owner's desktop session (session 1).
- [A1](cu28/A1-ssh-session-startapps.txt), `Get-StartApps` over ssh (session 0, `interactive=False`, 10:48:32): `Blender 5.3 | {6D809377-...}\Blender Foundation\Blender 5.3\blender-launcher.exe`, no `Blender 3.5`. 375 entries.
- [A2](cu28/A2-interactive-session-startapps.txt), the same script, same user, in the owner's session (session 1, `interactive=True`, 10:48:55): `Blender 3.5 | {6D809377-...}\Blender Foundation\Blender 3.5\blender-launcher.exe`, **no `Blender 5.3`**. 375 entries. Repeated at 10:56 after the Blender runs: [A3](cu28/A3-interactive-session-startapps-after-blender-runs.txt), same answer.
- Same files, both sessions: `C:\Program Files\Blender Foundation\` holds only `Blender 5.3`; `HKLM ...\Uninstall` has `Blender 5.3.1`; the only Blender shortcut file is `...\Start Menu\Programs\blender\Blender 5.3.lnk` (written 08:57 today); `C:\Program Files\Blender Foundation\Blender 3.5` does not exist ([B1](cu28/B1-helper-process.txt)).
- [I1](cu28/I1-explorer-appsfolder-5.3-appid.txt), in session 1 through the same Windows list the helper uses (`Shell.Application ... shell:AppsFolder`, as `uia-helper.ps1:575`): the 5.3 AppID `NOT FOUND (null)`; the 3.5 AppID `found, target=C:\Program Files\Blender Foundation\Blender 3.5\blender-launcher.exe exists=False`.
- **VERIFIED**: the helper's list is `Get-StartApps` in session 1, and in session 1 Windows' own list is stale: it still holds the uninstalled 3.5 and does not hold the installed 5.3. Session 0 reads the files fresh and is right. (Why the orchestrator's `Get-StartApps` over ssh showed only 5.3 and the helper's showed 3.5 is therefore a difference of session, not of user, folders or code.)

**B2. What 'started' means for 'Blender'.**

- The three raw replies: [b01](cu28/raw/b01-blender-plain.json) 10:52:42, [b02](cu28/raw/b02-blender-plain-again.json) 10:54:45, [b03](cu28/raw/b03-blender-plain-polled.json) 10:57:08, each `HTTP 502 uia_no_window "started, but no window appeared in 15 s (it may be asking for administrator rights on the screen)"` after 21 to 23 s.
- [B2](cu28/B2-poll-blender-plain.txt), the process list polled for 29 s while b01 ran: `blender_processes=0` on every line, and `t=6.7 NEW explorer pid=68004 parent=47844 cmd="C:\WINDOWS\explorer.exe" "shell:AppsFolder\{6D809377-6AF0-444B-8957-A3773F02200E}\Blender Foundation\Blender 3.5\blender-launcher.exe"` (parent 47844 = the helper). **VERIFIED: 'Blender' resolved to the 3.5 AppID, the helper started `explorer.exe shell:AppsFolder\<3.5 AppID>`, and no blender process ever appeared.**
- [C1](cu28/C1-explorer-processes.txt) (10:49): four earlier such starts by the helper at 10:12:17, 10:13:29, 10:14:01, 10:15:52 (the orchestrator's runs), each paired within 0.3 s with an `explorer.exe /factory,{75dff2b7-...} -Embedding` process.
- [D1](cu28/D1-problem-with-shortcut-text.txt): four windows titled **Problem with Shortcut**, owned by those four `/factory` explorers: "The item 'blender-launcher.exe' that this shortcut refers to has been changed or moved, so this shortcut will no longer work properly. Do you want to delete this shortcut? [Yes] [No]". **VERIFIED**: for those four starts, "started" meant Windows put a Yes/No question on the owner's screen (a "Yes" would delete a shortcut). Kheira never answered it and never saw it as the app's window: its title is not the app name, and its program is explorer.exe, which the helper does not take as the started program (`uia-helper.ps1:655-661`).
- [E1](cu28/E1-dismiss-dialogs.txt): I answered No to all four (10:54:00); the Blender 5.3 shortcut file is still there ([K1](cu28/K1-left-behind-check.txt)).
- **NOT KNOWN**: why my three runs (b01, b02, b03) left NO such dialog. Windows listed right after b02 at about 10:55 ([C5](cu28/C5-windows-right-after-blender-plain.txt)), 10:55:40 ([C7](cu28/C7-windows-later.txt)), hidden ones too at 10:55:57 ([F1](cu28/F1-explorer-windows-incl-hidden.txt)), and a 40 s poll at 0.4 s steps during b03 ([G1](cu28/G1-poll-windows-during-blender-plain.txt)): the stub explorer and its `/factory` partner came and went with no window of the shell's. The reply is the same 502 either way.
- **Exit**: the stub `explorer.exe shell:AppsFolder\...` ran and was gone in every poll; nothing else started.

**B3. The three answers of the card, reproduced.**

| What I typed | Raw reply | Answer |
|---|---|---|
| `Blender` | [b01](cu28/raw/b01-blender-plain.json) | 502 `uia_no_window` after 22 s (above) |
| `Blender 5.3` | [n01](cu28/raw/n01-blender-5.3.json) 10:51:44 | 502 `uia_failed` "Kheira found no app called Blender 5.3. Closest in the Start menu: Blender 3.5, Blend for Visual Studio 2022, Calendar, Ledger Wallet, Claude." (the same words the orchestrator got) |
| `C:/Program Files/Blender Foundation/Blender 5.3/blender.exe` | [n07](cu28/raw/n07-path-unquoted-fwd.json) | 502 `uia_failed` "A program to start must be a .exe file." after 0.08 s (never reached the helper) |

Also [n04](cu28/raw/n04-blend-two.json): `Blend` -> "More than one app fits Blend: Blend for Visual Studio 2022, Blender 3.5." So the helper's own words quote the stale `Blender 3.5` in five replies (n01, n02, n03, n04, n18).

**B4. The full path.**

- Unquoted, with spaces: [n07](cu28/raw/n07-path-unquoted-fwd.json) (`/`) and [n08](cu28/raw/n08-path-unquoted-back.json) (`\`): both "A program to start must be a .exe file." in 0.06 s. **VERIFIED**, and consistent with the code (form 8).
- Quoted: [l01](cu28/raw/l01-blender-quoted-exe.json) `"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"` -> **200 in 16.4 s, `"(Unsaved) — Blender 5.3.1"`, process `blender`, pid 33200**; [l02](cu28/raw/l02-blender-quoted-launcher.json) `blender-launcher.exe` -> 200 in 11.8 s, same window; [l03](cu28/raw/l03-blender-quoted-fwdslash.json) forward slashes -> 200 in 12.2 s. **VERIFIED: Blender 5.3.1 can be opened by open-app today, by its quoted full path.** Each was force-closed after ([H1](cu28/H1-forceclose-after-l01.txt), [H2](cu28/H2-forceclose-after-l02.txt), [H3](cu28/H3-forceclose-after-l03.txt): `now open: none`).
- [n15](cu28/raw/n15-blender-3.5-path-quoted.json): the quoted path of the uninstalled 3.5 -> 502 `uia_failed` "C:\Program Files\Blender Foundation\Blender 3.5\blender.exe is not on this machine" in 1 s. So a path to a missing program is answered clearly; an AppID to a missing program is not (B2).
- [n16](cu28/raw/n16-lnk-path-quoted.json): a quoted `.lnk` path -> "must be a .exe file."

**B5. The same forms on apps that work** (every row has a raw file in `cu28/raw/`; each opened app force-closed after, [H-after-*.txt](cu28/)).

| Typed | App | Reply |
|---|---|---|
| `Notepad` | Notepad | [p01](cu28/raw/p01-notepad-plain.json) 200 in 8.9 s |
| `notepad.exe` | Notepad | [p02](cu28/raw/p02-notepad.exe.json) 200 |
| `C:\Windows\System32\notepad.exe` (no space, no quotes) | Notepad | [p03](cu28/raw/p03-notepad-path-unquoted.json) 200 |
| `"C:\Windows\System32\notepad.exe"` | Notepad | [p04](cu28/raw/p04-notepad-path-quoted.json) 200 |
| `Calculator` | Calculator | [c01](cu28/raw/c01-calculator-plain.json) 200 (window `Calculator`, process ApplicationFrameHost) |
| `calc.exe` | Calculator | [c02](cu28/raw/c02-calc.exe.json) 200 |
| `"C:\Windows\System32\calc.exe"` | Calculator | [c03](cu28/raw/c03-calc-path-quoted.json) **502 `uia_no_window` after 20.7 s**, and the app WAS started: [H-after-c03](cu28/H-after-c03-calc-path-quoted.txt) `was open: CalculatorApp(13828)` |
| `Google Earth Pro` | Earth | [e01](cu28/raw/e01-earth-exact.json) 200 |
| `Google Earth` (starts with) | Earth | [e02](cu28/raw/e02-earth-prefix.json) 200 |
| `earth` (contains) | Earth | [e03](cu28/raw/e03-earth-contains.json) 200 |
| `"C:\Program Files\Google\Google Earth Pro\client\googleearth.exe"` | Earth | [e04](cu28/raw/e04-earth-path-quoted.json) 200 |
| `Excel` | Excel | [x01](cu28/raw/x01-excel-plain.json) 200 |
| `"C:\Program Files\Microsoft Office\Root\Office16\EXCEL.EXE"` | Excel | [x02](cu28/raw/x02-excel-path-quoted.json) 200 |
| `excel.exe` | Excel | [n10](cu28/raw/n10-excel.exe.json) **502 "found no app called excel.exe"** (HKLM App Paths has `excel.exe`, [A1](cu28/A1-ssh-session-startapps.txt) line 20) |
| `Microsoft Excel` | Excel | [n11](cu28/raw/n11-microsoft-excel.json) 502 no app (closest: Microsoft Edge, Microsoft Defender, ...) |
| `googleearth.exe` | Earth | [n12](cu28/raw/n12-googleearth.exe.json) 502 no app |
| `blender.exe` | Blender | [n02](cu28/raw/n02-blender.exe.json) 502 no app |
| `blender-launcher` | Blender | [n03](cu28/raw/n03-blender-launcher.json) 502 no app |
| `Blender 5.3.1` (the installed version) | Blender | [n18](cu28/raw/n18-blender-5.3.1.json) 502 no app |
| `cmd`, `"C:\Windows\System32\cmd.exe"` | refused | [n13](cu28/raw/n13-cmd.json), [n14](cu28/raw/n14-cmd-path.json) 502 `uia_not_supported` "shells and system tools are not allowed" in 0.05 to 0.13 s |
| empty | none | [n06](cu28/raw/n06-empty.json) 400 "Say which app to start, for example notepad." |
| `zzqx` | none | [n05](cu28/raw/n05-nomatch.json) 502 no app + 5 closest |
| `Blender Foundation\Blender 5.3\blender.exe` | none | [n09](cu28/raw/n09-relative.json) 502 "plain words only" |

Notes on this table. (1) Notepad's window title in the replies is a tab Notepad restored by itself, not text I typed. (2) Earth `e03` and `e04` answer with the window `Google Earth Crash Detected`: **that is my force-close** (cu20 found that a clean close avoids it), not a Kheira result; the app did open. (3) After c03 I force-closed `CalculatorApp`; nothing was left ([H5](cu28/H5-forceclose-final.txt)).

**B6. What the hand test I made showed.** [I1](cu28/I1-explorer-appsfolder-5.3-appid.txt): `explorer.exe shell:AppsFolder\<the 5.3 AppID>` run in session 1 started no Blender in 25 s (`blender=0` on all 13 lines) and opened a File Explorer "Documents" window ([F2](cu28/F2-explorer-windows-final.txt), closed by me, [K2](cu28/K2-close-documents-window.txt)). So even the correct 5.3 AppID cannot be started in session 1 while Windows' list there is stale. This was a hand test, not Kheira's code path.

## Verdict

| # | Cause or claim | Verdict | Evidence |
|---|---|---|---|
| V1 | 'Blender' fails because it resolves to the stale Start menu entry `Blender 3.5` (uninstalled), whose program is gone, so Windows starts nothing and Kheira finds no window | **PROVEN** | A2 (list holds 3.5, not 5.3), B2 (`explorer.exe shell:AppsFolder\...\Blender 3.5\...` started by the helper pid 47844, `blender_processes=0` for 29 s), n04 ("Blender 3.5" is in the helper's list), reply b01 |
| V2 | 'Blender 5.3' is "not found" because the helper's list does not hold 5.3 | **PROVEN** | n01 (the reply lists `Blender 3.5` as closest), A2, I1 (`ParseName` of the 5.3 AppID = null in session 1) |
| V3 | The helper's list differs from the orchestrator's `Get-StartApps` because of the SESSION (helper: session 1; ssh: session 0), not the user or the folders | **PROVEN** (same user, same disk, two answers) | A1 vs A2 |
| V4 | A full path with spaces and no quotes is refused because Kheira cuts it at the first space | **PROVEN** | n07, n08 (0.06 s, never reached the helper); `launch.ts:96-99`, `:115-122`; the same path in quotes opens Blender (l01, l02, l03) |
| V5 | The message "it may be asking for administrator rights on the screen" is wrong for V1 | **PROVEN** | b01-b03 carry it; the cause is V1 (no rights question exists in B2, D1) |
| V6 | Why session 1's Windows list is stale (still has 3.5, lacks the 5.3 shortcut written at 08:57) | **NOT PROVEN** | Observed: the shell in session 1 (`explorer.exe` pid 19096 since 12 Dec) answers the same through `Get-StartApps` and `shell:AppsFolder` (I1), and three `Get-StartApps` runs 10:48 to 10:56 did not change. GUESS: that shell's cache of the Start menu was not refreshed after the 3.5 uninstall and the 5.3 install. Would be proven by: with the owner's yes, sign out and in (or restart the shell), then `Get-StartApps` in session 1 shows 5.3 and not 3.5 |
| V7 | Whether plain 'Blender' would open Blender 5.3 once that list is fresh | **NOT PROVEN** | Would be proven by the same refresh followed by one open-app 'Blender'. Not tried: it needs a shell restart (not allowed on this card) |
| V8 | The "Problem with Shortcut" dialog is what the owner sees | **PROVEN for four runs, NOT KNOWN for the next three** | D1 (four dialogs, text quoted); b01-b03 left none (B2) |
| V9 | A path to a Store app's stub (`calc.exe`) starts the app but Kheira reports no window | **PROVEN that it is a 502 with the app running** (c03 + `CalculatorApp(13828)`); **GUESS for the cause**: a path launch has no title hint (`launch.ts:123` `title: ""`) and the process name `CalculatorApp` is not `calc` (`uia-helper.ps1:655-661`); I did not isolate it |
| V10 | `excel.exe`, `googleearth.exe`, `blender.exe` are not accepted although the programs are installed and `excel.exe` has an App Paths entry | **PROVEN** | n10, n12, n02; `rg "App Paths"` finds no reader |
| V11 | The unit tests cover "full path and name" | **NOT TRUE** | Section A: forms 4, 5, 8, 9, 11 have no test; forms 2, 3 are tested only on a hand-written, always-correct list |

Answer to Cheng, plainly. Blender 5.3.1 is installed and works: open-app starts it today if the path is in quotes (l01-l03). The plain name 'Blender' fails because the owner's Windows Start menu list in his own session still shows the removed Blender 3.5 and does not show 5.3 (Kheira only reads that list). The unquoted full path fails because Kheira cuts it at the first space. No unit test covers either.

## Live checklist

Every naming form x app x the answer a basic owner expects. "Today" is the live answer of 22 Dec (raw file named). "Expected" is what a fix card must make true; rows marked **owner** are choices for Cheng. Each row becomes (a) one `scripts/regress-desktop` apps check `nf<NN>` (live, Ryzen) and (b) one unit test with the same typed text on a list that includes the awkward case (the test list name is in the last column).

| id | Form | Typed | App | Today (22 Dec) | Expected | Unit test to write (list it runs on) |
|---|---|---|---|---|---|---|
| nf01 | plain name | `Blender` | Blender 5.3 | 502 no window, nothing started (b01) | 200, Blender window | list with a stale `Blender 3.5` (program gone) and no `Blender 5.3` in Get-StartApps; the resolver must still find 5.3 from the Start menu shortcut files |
| nf02 | exact Start menu name | `Blender 5.3` | Blender | 502 not found (n01) | 200 | same list |
| nf03 | name with a version it does not have | `Blender 5.3.1` | Blender | 502 not found (n18) | 200 (typed text starts with a name the menu has) **owner** | list with `Blender 5.3` |
| nf04 | stale name | `Blender 3.5` | none installed | not run (would start nothing and may show the shell's dialog) | 502 plain "Blender 3.5 is not installed on this machine" and NO start | list where the entry's program does not exist |
| nf05 | exe file name | `blender.exe` | Blender | 502 not found (n02) | 200 | list entries carry their program file |
| nf06 | exe file name | `blender-launcher.exe` / `blender-launcher` | Blender | 502 not found (n03) | 200 | same |
| nf07 | exe file name | `excel.exe` | Excel | 502 not found (n10) | 200 | App Paths / program-file lookup |
| nf08 | exe file name | `googleearth.exe` | Earth | 502 not found (n12) | 200 | same |
| nf09 | exe file name | `notepad.exe` | Notepad | 200 (p02) | 200 (keep) | exists (`launch.test.ts:63`) |
| nf10 | full path, spaces, NO quotes, backslash | `C:\Program Files\Blender Foundation\Blender 5.3\blender.exe` | Blender | 502 "must be a .exe file" (n08) | 200 | path with a space, no quotes, ends in `.exe` |
| nf11 | full path, spaces, NO quotes, forward slash | `C:/Program Files/Blender Foundation/Blender 5.3/blender.exe` | Blender | 502 (n07) | 200 | same |
| nf12 | full path, spaces, quotes | `"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"` | Blender | 200 in 16 s (l01) | 200 (keep) | exists (`launch.test.ts:157`) |
| nf13 | full path, quotes, forward slash | `"C:/Program Files/Blender Foundation/Blender 5.3/blender.exe"` | Blender | 200 (l03) | 200 (keep) | add |
| nf14 | full path to the launcher | `"C:\...\Blender 5.3\blender-launcher.exe"` | Blender | 200 (l02) | 200 (keep) | add |
| nf15 | full path, no space, no quotes | `C:\Windows\System32\notepad.exe` | Notepad | 200 (p03) | 200 (keep) | exists (`:152`) |
| nf16 | full path, quotes | `"C:\Windows\System32\notepad.exe"` | Notepad | 200 (p04) | 200 (keep) | add |
| nf17 | full path of a program that is gone | `"C:\Program Files\Blender Foundation\Blender 3.5\blender.exe"` | none | 502 "is not on this machine" (n15) | 502 same words (keep) | add (helper side; `helper.test.ts`) |
| nf18 | full path of a Store app stub | `"C:\Windows\System32\calc.exe"` | Calculator | 502 no window, app running (c03) | 200, Calculator window | list or fake helper with a window whose program is not the started one |
| nf19 | full path, quotes | `"C:\Program Files\Microsoft Office\Root\Office16\EXCEL.EXE"` | Excel | 200 (x02) | 200 (keep) | add |
| nf20 | full path, quotes | `"C:\Program Files\Google\Google Earth Pro\client\googleearth.exe"` | Earth | 200 (e04) | 200 (keep) | add |
| nf21 | path to a shortcut file | `"C:\...\Blend for Visual Studio 2022.lnk"` | none | 502 "must be a .exe file" (n16) | 502 (keep); say "a shortcut file, give the program" **owner** | add |
| nf22 | plain built-in | `Notepad` | Notepad | 200 (p01) | 200 (keep) | exists |
| nf23 | plain built-in | `Calculator`, `calc.exe` | Calculator | 200 (c01, c02) | 200 (keep) | exists |
| nf24 | exact name | `Google Earth Pro` | Earth | 200 (e01) | 200 (keep) | add on a real-shaped list |
| nf25 | starts with | `Google Earth` | Earth | 200 (e02) | 200 (keep) | exists in kind (`:76`) |
| nf26 | contains | `earth` | Earth | 200 (e03) | 200 (keep) | exists in kind |
| nf27 | exact name | `Excel` | Excel | 200 (x01) | 200 (keep) | add |
| nf28 | long product name | `Microsoft Excel` | Excel | 502 not found (n11) | 200 or the plain answer "closest: Excel" **owner** | add |
| nf29 | two matches | `Blend` | none | 502 "More than one app fits Blend: Blend for Visual Studio 2022, Blender 3.5" (n04) | 502 naming the two real ones (no stale `Blender 3.5`) | stale entry must not count |
| nf30 | no match | `zzqx` | none | 502 not found + 5 closest (n05) | same | exists (`:86`) |
| nf31 | refused | `cmd` / `"C:\Windows\System32\cmd.exe"` | none | 502 refused (n13, n14) | same | exists (`:47`, `:161`) |
| nf32 | empty | `` | none | 400 (n06) | 400 | exists |
| nf33 | relative path | `Blender Foundation\Blender 5.3\blender.exe` | none | 502 "plain words only" (n09) | 502 same | exists (`:41`) |
| nf34 | the shell asks a question instead of starting | the 3.5 AppID | none | Windows shows "Problem with Shortcut ... Do you want to delete this shortcut?" (D1, four times) and Kheira says "no window appeared" | Kheira says what the window says, answers nothing, and never says "administrator rights" | fake window list holding an explorer-owned dialog |

Every "Expected 200" row ends with the app force-closed (owner rule) and, for Blender, the title check `Blender 5.3.1`.

## Fix card proposal

One fix card, code and tests only, no install, no shell restart. The owner decides; I did not create it. `scripts/v140_cards.py` form; every path in `owns` is in `git ls-files`.

```python
 C(key="cu29", kind="fix", who="t3-claude", pts=5, wave=22, after=["cu28"], go=GO29,
   title="v1.4.0 cu29: open-app finds a program by name, exe name and full path, even when Windows' Start list is stale",
   owns=["aux/packages/pane/src/desktop/launch.ts", "aux/packages/pane/src/desktop/launch.test.ts", "aux/packages/pane/src/desktop/helper/uia-helper.ps1",
         "aux/packages/pane/src/desktop/helper.test.ts", D + "cu29/**", LEARN],
   accept=ACC("pane"),
   steps=["Why (VERIFIED, " + D + "cu28-open-app-names-diagnose.md Evidence B1-B4): (1) the helper's Start list is Get-StartApps in the owner's session and that session's Windows list is stale (Blender 3.5 uninstalled but listed, 5.3 installed but missing), so 'Blender' starts a missing program and 'Blender 5.3' is not found; (2) an unquoted full path with a space is cut at the first space (launch.ts splitCommandLine), so C:\\Program Files\\...\\blender.exe is refused; (3) exe names (blender.exe, excel.exe) are only searched as Start menu NAMES; (4) a path to a Store app stub (calc.exe) starts the app but finds no window. NOT PROVEN: why the Windows list is stale (cu28 V6). " + TR("trail skeleton aux/packages/pane/src/desktop/launch.ts"),
          "Tests FIRST, red on main (quote the red run): the checklist rows nf01 nf02 nf04 nf05 nf06 nf07 nf08 nf10 nf11 nf18 nf29 nf34 of " + D + "cu28-open-app-names-diagnose.md, each with the typed text from the table and a list that holds the awkward case (a stale entry whose program is gone; a program missing from Get-StartApps but present as a Start menu shortcut file; a quoted and an unquoted path with spaces; a window of a Store app started from its stub). Rows marked 'keep' get a test only if the table says 'add'.",
          "Build to green: (a) an unquoted text that starts with a drive letter and ends in .exe is ONE path (the quoted form and arguments keep working); (b) the helper's apps list adds the shortcut files of both Start menu folders (per-user and common, read as files, not through the shell cache) and drops an entry whose program file is missing, so the list is right even when the shell's is not; (c) a typed name ending in .exe matches the program file of a list entry, and an App Paths entry; (d) a path launch of a Store app stub finds the app's window by the program that opened it; (e) an explorer-owned window that appears after an AppID start is reported with its own words, and 'administrator rights' is said only when the elevated check says so. Never answer a shell question for the owner, never Yes.",
          "Run the accept (ryzen-test.sh . pane), quote red then green. Live gate after a later install (orchestrator, owner's yes): scripts/regress-desktop apps checks nf01 nf02 nf05 nf10 nf11 nf12 nf18 on Ryzen with Blender 5.3 installed, Blender and the other apps force-closed first and after; every nf row of the checklist 'Expected' column holds."],
   test="the twelve checks of step 2, red on main, green after; the live gate rows",
   out="any shell restart or sign-out; a Windows setting; install; Paint; the desktop test files of cu21; effibit01."),
```

Cost 5 points: two files of logic (`launch.ts`, `uia-helper.ps1`), two test files, about twelve new tests. If the owner wants it smaller: cut (c) and (e) into a second card (cu30, 2 points, same files) and keep (a), (b), (d) in cu29; or ship only (a) first (1 point: it alone makes the full path in the owner's own wording work, nf10 and nf11). A separate optional card (cu31, test files only, owns under `scripts/regress-desktop/`) would turn the checklist rows into live apps checks; I did not write it because the exact files depend on the cu21 layout and the owner has not said he wants it ahead of the fix.

**What the owner can do today, without a fix** (GUESS that it helps; V6/V7 NOT PROVEN): sign out of Windows on Ryzen and back in, then try 'Blender' again. Until then, open Blender with the quoted full path (`"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"`): proven to work (l01-l03).

## Left on Ryzen (checked 11:05)

No test app running, no scheduled task, no file of mine under `C:\Users\Public`, no dialog or File Explorer window of mine ([K1](cu28/K1-left-behind-check.txt), [K2](cu28/K2-close-documents-window.txt), [C8](cu28/C8-windows-final.txt)). Two idle `explorer.exe /factory ... -Embedding` helper processes started by my 10:59 and 11:03 starts were still listed at 11:04 and exit on their own (the four from the orchestrator's runs went when their dialogs were answered). The Blender 5.3 start-menu shortcut is untouched. The 10:12 to 10:15 runs of the orchestrator were not mine; I read their leftovers only.
