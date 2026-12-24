---
title: "Windows installer: hash without Get-FileHash, checked on PowerShell 5.1"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_9245c79e
cost: { minutes: 19, tokens: 145221 }
id: l-31443d68
scope: repo
status: active
replaces: l-c3e817bc
src: agent
touches:
  - packaging/get/install.ps1
  - core/internal/release/version.go
  - packaging/get/test-install.ps1
  - scripts/test_install.py
---

Decided (v1.5.0 ax7, packaging/get/install.ps1): a system install fetches and checks aux-windows-amd64.tar, its sig.json and owner-keys.json before anything changes (inside Install-Trellis), and compares the version in sig.json with the installed one (Get-AgentPartPlan, Compare-TrellisVersion, same order as core/internal/release/version.go because 5.1 has no [semver]). The installed version comes from 'ctl status' of the NEW checked trellisd.exe in the temp folder, not the installed one (Get-InstalledAgentVersion): it is there after an uninstall that kept the state, and a half-written installed trellisd.exe cannot block a second run; it is not run when the core state folder is missing. After the change has begun, Install-AgentPart is the only place that runs ctl stage: exit 6, and it starts the service first on a machine that had an agent part. Same version: no ctl stage, but owner-keys.json is still copied, so running the installer again repairs a failed copy. An install for one user never stages, also from an elevated shell with -Mode user.

Windows PowerShell 5.1, proven with a probe run: 'powershell -File script.ps1 -WhatIf' makes WhatIfPreference global, Get-FileHash is a script function there, and its ForEach-Object ProviderPath then returns nothing, so every hash was null. A real install (no -WhatIf) was not affected; 'install.ps1 -WhatIf' was, on main too. So Get-TrellisSha256 uses SHA256CryptoServiceProvider. Do not go back to Get-FileHash: pwsh 7 on Linux would not notice (its Get-FileHash is compiled); test-install.ps1 has a stand-in check that does.

Watch out in packaging/get/test-install.ps1: (1) run child scripts through Run-Exe: in 5.1 a child's stderr through 2>&1 under ErrorActionPreference Stop aborts the whole file. (2) Windows resets ProgramFiles in every new process, so a child install.ps1 sees the real C:\Program Files; -Check also asks for the machine's service, tasks, accounts and profiles. The system -Check cases go through a wrapper (check-system.ps1) that sets the folder again and hides those. The -WhatIf cases do not, so on Windows their 'nothing written under Program Files' check proves nothing about Program Files. (3) scripts/test_install.py and test_install_overlord.py check the order of calls inside Install-Trellis, not the first match in the file.

Run it under 5.1 with /home/ngom/.local/bin/kheira-winps-test <worktree> (limited rights; 86 ok here). Not run: an elevated Windows shell. A -WhatIf system run without Administrator on a machine that has a core state folder stops with exit 6 (ctl status needs an Administrator). Not done here: stopping or starting the task TrellisAux (ax8), upgrading an existing machine (ax9).
