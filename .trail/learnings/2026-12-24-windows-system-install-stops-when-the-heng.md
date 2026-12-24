---
title: Windows system install stops when the agent part cannot go in
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_9245c79e
cost: { minutes: 19, tokens: 200647 }
id: l-c3e817bc
scope: repo
status: active
src: agent
touches:
  - packaging/get/test-install.ps1
  - scripts/test_install.py
  - scripts/test_install_overlord.py
  - packaging/get/install.ps1
  - core/internal/release/version.go
---

Decided (v1.5.0 ax7, packaging/get/install.ps1): a system install fetches and checks aux-windows-amd64.tar, its sig.json and owner-keys.json before anything changes (install.ps1:387, inside Install-Trellis), and compares the version in sig.json with the installed one (Get-AgentPartPlan :278, Compare-TrellisVersion :253, same order as core/internal/release/version.go because 5.1 has no [semver]). The installed version comes from 'ctl status' of the NEW checked trellisd.exe in the temp folder, not the installed one (Get-InstalledAgentVersion :285): it is there after an uninstall that kept the state, and a half-written installed trellisd.exe (power cut) cannot block a second run; it is not run at all when the core state folder is missing. After the change has begun, Install-AgentPart :300 is the only place that runs ctl stage: it fails with exit 6 and starts the service first on a machine that had an agent part.

Same version: no ctl stage, but owner-keys.json is still copied. Skipping the copy too would mean a failed copy could never be repaired by running the installer again, and the trial would never end.

An install for one user never stages now, also from an elevated shell with -Mode user (before, that case could stage).

Watch out: scripts/test_install.py and scripts/test_install_overlord.py check the order of calls inside Install-Trellis, not the first match in the file, because Install-AgentPart is defined above it. A -WhatIf system run without Administrator on a machine that already has a core state folder stops with exit 6 (ctl status needs an Administrator). Not done here: stopping or starting the task TrellisAux (ax8), upgrading an existing machine (ax9). test-install.ps1 has not been run on Windows or under Windows PowerShell 5.1; reading packaging/get/test-install.ps1, its check of the per-user bin folder looks likely to fail from an elevated Windows shell (dot-sourcing defaults to system mode there), a line that was there before.
