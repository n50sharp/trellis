# cu23: Paint opens through open-app

**What changes for the owner.** Opening Paint through open-app no longer stops at `mspaint.exe is not on this machine` when
Windows has moved Paint to the Store. Kheira still looks in `System32` and the Windows folder first. If an allowed built-in
app is not in either folder, Kheira checks the current user's app-alias folder (`%LOCALAPPDATA%\Microsoft\WindowsApps`) and,
if it is absent there and has a known Store app id, starts it by that Store app id.

Only the 6 built-in apps already on Kheira's allowed list (`notepad.exe`, `calc.exe`, `mspaint.exe`, `explorer.exe`,
`charmap.exe`, `snippingtool.exe`) use this lookup. Shells, system tools, and every name on the refused list stay refused
even if a matching file exists in `WindowsApps`. Any other name still answers `is not on this machine`.

## Verified and not verified

| Claim | Status |
|---|---|
| Paint on Ryzen is missing from `System32` and `Windows`, present as `%LOCALAPPDATA%\Microsoft\WindowsApps\mspaint.exe`, and registered as `Microsoft.Paint_8wekyb3d8bbwe!App` | VERIFIED by cu20 on Ryzen (`docs/v1.4.0/cu20/paint-lookup-check.txt`, `docs/v1.4.0/cu20-desktop-open-close-diagnose.md` Evidence B5) |
| Before this fix, `LaunchApp` answered `uia_failed: mspaint.exe is not on this machine` for WindowsApps-only and Store-only Paint, and had no `$script:launchBuiltins` list | VERIFIED on Ryzen in Windows PowerShell 5.1 with faked files/windows/processes: [red-run.txt](red-run.txt) (`cf660c5cab`, 508 pass / 5 fail) |
| After this fix, allowed built-ins fall back to `%LOCALAPPDATA%\Microsoft\WindowsApps` then Store app id; non-listed names answer `is not on this machine`; all 18 names in `$script:launchRefused` stay refused even in `WindowsApps`; `$script:launchBuiltins` matches `launch.ts` `BUILTINS` | VERIFIED on Ryzen via `kheira-accept --filter @trellis/pane test`: [green-run.txt](green-run.txt) (`f65d6c1490`, 513 pass / 0 fail, `accept-ok`) |
| Paint opens live through `open-app` on Ryzen with HTTP 200 and a Paint window | NOT VERIFIED. Needs a later Ryzen install (only on Cheng's yes) and the live check below |
| `Test-Path -LiteralPath $alias -PathType Leaf` and `Start-Process -FilePath $alias` behave cleanly on Windows 11's 0-byte Paint app-execution alias reparse point | GUESS. Not tested against the real WindowsApps alias file; live check will prove it |

## Not done / out of scope

- Store app ids for built-ins other than Paint (`notepad.exe`, `calc.exe`, `explorer.exe`, `charmap.exe`, `snippingtool.exe`) were not guessed; they are left empty until verified on Ryzen.
- Closing windows, reusing windows (cu22), Ryzen install, desktop regression test files, and effibit01 are out of scope.
- Separate observation (not changed here): `$script:launchRefused` in `uia-helper.ps1:543` holds 4 names (`powershell_ise`, `conhost`, `bash`, `wsl`) that `launch.ts` `REFUSED` does not list; the helper still refuses them.

## Live check (orchestrator, after an install the owner agreed to)

On Ryzen, send one `open-app` request for `Paint`. Pass: HTTP 200 with a Paint window.
