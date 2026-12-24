---
title: "v1.5.0 ax9: install.ps1 upgrades an existing Windows machine: starter converted, folder moved, a minion without a join line"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_be09a59a
cost: { minutes: 90 }
id: l-5c1be9a7
scope: repo
status: active
src: agent
touches:
  - packaging/get/install.ps1
  - packaging/get/test-install.ps1
  - scripts/test_install_service.py
---

Decided (packaging/get/install.ps1). Get-AgentPartPlan has the order of docs/v1.5.0/ax0-installed-folder-and-installer.md 4.3: slot-file, convert-starter, kept-core, folder, stage, then the rest. aux-slot.mjs goes first because a converted starter needs its 'set SLOTDIR=' line when an old core answers with exit 2.

Convert-Starter compares the command lines of aux-run.cmd with two known lists (the v1.4.7 script and the hand-made file). 'rem' lines, plain 'set' lines and the arguments behind main.js are the owner's and stay. A 'set SLOT=' after the call line, a line that still names the old folder, or any other command is refused with exit 6 before anything changes. The text is handled as Latin1 (one character for each byte), so bytes outside ASCII survive. The sample of the hand-made file is docs/v1.4.0/cu1/aux-launcher.raw.txt; read only on Ryzen on 24 Dec: the installed file is the same byte for byte, apart from the user name that the sample leaves out. A starter without the task is still written new, not converted (ax8: any user can create that file).

Remove-OldKeptCore asks trellisd.lkg itself. Tried on Ryzen with a small test program: a process started without the shell runs under the name .lkg, so no copy under an .exe name is needed. If the old core cannot be deleted the folder keeps its name, because trellis-boot could bring that core back and it would find no agent part.

Move-AgentFolder looks at state.json like SlotsDir in core/internal/release/slots.go: a new folder without it does not hide an old one that has it, so the installer then says that the old one stays in use.

Install-Trellis has one catch for every error after the stop: Restart-Stopped starts what Get-StoppedParts found before the stop, the service first. Install-AgentPart no longer starts anything itself. It means 'was there', not 'was running': a service the owner had stopped is started too.

-From <dir> with fleetd\pin.json and no join line is the upgrade of a minion. [fleet] is written only when core.toml has none (an uninstall that keeps the state removes core.toml). Set-TomlKeys changes the two browser keys of [pane] in place, also for -Overlord, where the old code dropped replay_days.

Watch out:
(1) Test-Path says False for ...\aux under Windows PowerShell 5.1 although the folder is there. Use System.IO with Get-LongPath.
(2) $j is a small table in an upgrade (Read-Pin): $j.invite is $null there and $null -ne '' is true, so every write of invite, key or pin must stay behind 'not $upgrade'.
(3) A full Install-Trellis runs in test-install.ps1 with everything fake (Invoke-Faked). A new call that reaches the machine needs a fake there first; Run-Upgrade refuses to run when a function to fake is missing.
(4) If 'trellis-boot install' fails after the old service was removed, there is no service to start again; the installer says so and the way out is another run.

Not done: the rights of C:\ProgramData\Trellis (ax36), the guides (ax11), a waiting trellisd.next of an update that was cut off. Never run: the upgrade on a real machine with Administrator, and test-install.ps1 on Linux by the author (no pwsh there; the gate runs it).
