# Kheira v1.5.0 Windows test checklists

Source: [ax0-installed-folder-and-installer.md](ax0-installed-folder-and-installer.md) section 4.7. Do not run without Cheng's go-ahead. Write the outcome in the **Result** column.

## Checklist W: first install on a normal Windows 11 (not a preview)

| | Do | Expect | Result |
|---|---|---|---|
| W1 | `winver` | A released Windows 11 build, not Insider. Write it down. | |
| W2 | Download and unzip the release with `Expand-Archive` | `Test-Path ...\get\install.ps1` is `True`; no folder called `aux` or `_aux` anywhere in it. | |
| W3 | On a copy of the release with the agent bundle file (`aux-windows-amd64.tar`) taken out: `install.ps1 -Overlord -From <copy>` | Stops with a plain error and non-zero exit code: `trellis install: the agent part cannot be installed, nothing was changed: cannot read aux-windows-amd64.tar from <copy>. -CoreOnly installs without the agent part.` (or `SHA256SUMS does not list aux-windows-amd64.tar` if removed from `SHA256SUMS`). Then `install.ps1 -Check` prints `trellis install: check ok: nothing left` (exit 0). | |
| W4 | `install.ps1 -Overlord -From <release> -AuthKeyFile <file>`, one command | Prints `trellis install: the agent part is running (overlord)`, the one-time setup link, and ends with `trellis install: overlord installed; open the link above to finish setup` (exit 0). Note the minutes. | |
| W5 | `Test-Path C:\ProgramData\Trellis\auxiliary\state.json`; `Test-Path -LiteralPath '\\?\C:\ProgramData\Trellis\aux'` | `True`; `False`. | |
| W6 | `(Get-Service TrellisBoot).Status; (Get-ScheduledTask TrellisAux).State`; `Get-Content C:\ProgramData\Trellis\aux-slot.cmd` | `Running`, `Running`; two lines `set SLOT=<slot>` and `set SLOTDIR=...\auxiliary\<slot>`. | |
| W7 | Wait 12 minutes, then `trellisd.exe ctl status` | The active slot is confirmed and no trial is running. | |
| W8 | Finish setup in the browser; ask the chat "Reply with just the word OK"; ask it to open Notepad | It answers; Notepad opens for the desktop user. If not, look in the antivirus quarantine for `uia-helper.ps1`. | |
| W9 | **Before any restart of Windows**: make the backup key, run a backup, open its folder | It has `auxiliary\config\agents\overlord.toml`; no folder called `aux`. | |
| W10 | Restart Windows, sign in to nothing | Both `TrellisBoot` and `TrellisAux` are `Running` again and the page opens from another device. | |
| W11 | Paste a minion line on a second normal Windows 11 | Prints `trellis install: the agent part is running (missioner)` and ends with `trellis install: joined realm <realm_id>: link up, node <node_id>` (exit 0) or `trellis install: quarantined: <reason>` (exit 8). | |
| W12 | Run the same installer again on the first machine | Prints `trellis install: agent part: already at <version>` (exit 0); `auxconf\agents\overlord.toml` has the same hash; `TrellisAux` has the same registration date; one agent account (`overlord`). | |
| W13 | `install.ps1 -Uninstall -Purge`, then `-Check` | `-Uninstall -Purge` prints `trellis install: removed the boot service, the agent part, binaries, browser, agent users, config and state` and `trellis install: check ok: nothing left` (exit 0); `-Check` prints `trellis install: check ok: nothing left` (exit 0). | |

## Checklist R: upgrade of Ryzen from 1.4.7

This is a preview build; it proves the upgrade, not normal Windows. On Ryzen, put the release folder and everything saved in R1 on a drive other than `C:`. The installed Kheira stays in `Program Files` and `ProgramData`.

| | Do | Expect | Result |
|---|---|---|---|
| R1 | Before: save `aux-run.cmd`, the hashes of `auxconf\agents\*.toml`, `ctl status`, and the `TrellisAux` task's registration date | Kept for the comparison. | |
| R2 | Run the 1.5.0 installer (`install.ps1 -Overlord -From <release>`) | Prints `trellis install: removed the kept older core ...\trellisd.lkg (<version>): it cannot find the agent part in its new folder` (if an older `trellisd.lkg` existed), `trellis install: ...\aux-run.cmd was changed; the old file is kept as ...\aux-run.cmd.bak-<timestamp>`, `trellis install: the folder of the agent part is now C:\ProgramData\Trellis\auxiliary`, `trellis install: the agent part is running (overlord)`, and `trellis install: overlord installed; open the link above to finish setup` (exit 0). | |
| R3 | Compare `aux-run.cmd` with its dated copy (`aux-run.cmd.bak-...`) | Only the two starter changes (`rem kheira-starter 2` plus `trellisd.exe ctl slot-dir --cmd` before `aux-slot.mjs`, and `<Data>\aux\%SLOT%` replaced by `%SLOTDIR%`); `set TRELLIS_PROTOTYPE_OPEN=1` and `set TRELLIS_UIA_USER=...` are still there. | |
| R4 | The folders | `C:\ProgramData\Trellis\auxiliary` exists, `C:\ProgramData\Trellis\aux` is gone, and a `trellisd.lkg` older than `1.5.0` is gone. | |
| R5 | Settings hashes, the task date, the agents list | The same as in R1. | |
| R6 | Only if Cheng wants the rehearsal: make the new agent part fail in its first 10 minutes | The previous agent part runs again from `auxiliary`. | |
| R7 | Attach the God's Eye View tab again (it drops on every install), then the usual end-to-end run | As after any install. | |
| R8 | Only on Cheng's yes for effibit01: update it from the Overlord | It keeps `aux`; both `TrellisBoot` and `TrellisAux` are `Running`; confirmed after 12 minutes. | |
| R9 | Only on Cheng's yes for effibit01, after R8: `install.ps1 -From <release>` with no join line | Prints `trellis install: the folder of the agent part is now C:\ProgramData\Trellis\auxiliary`, `trellis install: the agent part is running (missioner)`, and `trellis install: joined realm <realm_id>: link up, node <node_id>` (exit 0); `aux` is gone; `fleetd\pin.json` has the same hash as before. | |
