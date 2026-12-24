---
title: "v1.5.0 ax8: install.ps1 puts in the agent part and starts it, in one run"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_10746ad1
cost: { minutes: 75 }
id: l-7e42a9c6
scope: repo
status: active
replaces: l-31443d68
src: agent
touches:
  - packaging/get/install.ps1
  - packaging/get/test-install.ps1
  - scripts/test_install_service.py
---

Decided (packaging/get/install.ps1, system install only). Get-AgentPartPlan is pure: facts from Get-AgentPartFacts in, ordered step names out; Install-AgentPart runs them while the service is stopped, because ctl stage and ctl agent create need the ledger lock. The 'stage'/'same'/'older' answer that ax7 called Get-AgentPartPlan is now Get-BundlePlan. The folders come before the account and the settings file, because the settings file needs auxconf\agents. Start-AgentPart then starts the task TrellisAux and reads only what was written to trellis-aux.log after the start: an old 'aux-node ready' line does not count (docs/install/windows-agent-part.ps1 accepted one). Not ready in 120 s is exit 7 with the last log lines, before the setup link or the wait for the link.

A starter without the task is written again, not kept: C:\ProgramData\Trellis lets every user create files (seen with Get-Acl on Ryzen), and the task runs aux-run.cmd as SYSTEM. For the same reason Write-StarterFile deletes first, and an empty aux-slot.cmd is made at once.

Stop-AgentTask is in an install too, not only in -Uninstall: node.exe is renewed on every run and a running node.exe cannot be replaced. A -CoreOnly install does not touch the task.

The default of -DesktopUser is the full account name (MACHINE\name): icacls and the principal of the helper task take it as it is. A name with a character that cmd.exe reads is refused, as is a name that is no account.

Still true from ax7: a system install fetches and checks aux-windows-amd64.tar, its sig.json and owner-keys.json before anything changes. The installed version comes from 'ctl status' of the NEW checked trellisd.exe, so an uninstall that kept the state or a half-written installed file cannot block a run. Get-TrellisSha256 must not go back to Get-FileHash: under Windows PowerShell 5.1 with -File and -WhatIf it returns nothing, and pwsh 7 does not show that.

Watch out:
(1) The main block matched '^E(\d+): (.*)$', which fails on a message with line breaks, so an exit 7 with log lines ended as 6. It needs (?s).
(2) A fake for a ScheduledTasks function in the SAME scope as the caller is lost when New-ScheduledTaskAction loads the module: the real Register-ScheduledTask ran in a probe (refused, no Administrator). In test-install.ps1 the fakes are in the function scope of Invoke-Faked and Register-AgentTask itself is faked. Never call the real Register-AgentTask from a test.
(3) Windows gives every new process the real ProgramFiles; system cases in test-install.ps1 go through the wrapper hermetic.ps1.
(4) The starter is UTF-8 and cmd.exe reads it in the console code page: a desktop user name with other than ASCII letters is probably garbled. Not tried.
(5) Without Administrator the task TrellisAux cannot be seen, so -Check from a normal prompt does not report it.

Not done here: changing the starter of an existing machine (its desktop user line too), moving the old folder, starting the task again when a step between Stop-AgentTask and Install-AgentPart fails, a minion upgrade without a join line (all ax9). Never run: a real install with Administrator, and test-install.ps1 on Linux.
