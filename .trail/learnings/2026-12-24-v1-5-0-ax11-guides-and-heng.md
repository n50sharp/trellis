---
title: v1.5.0 ax11 guides and checklists
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_aad146f3
id: l-460a0337
scope: repo
status: active
src: agent
touches:
  - docs/INSTALL-WINDOWS.md
  - docs/INSTALL.md
  - packaging/get/README.md
  - docs/MANUAL.md
  - docs/voice.md
  - scripts/regress-page-chat/README.md
  - docs/fleet-tail.md
  - docs/minion-remote-access.md
  - docs/traces.md
  - docs/v1.5.0/windows-test-checklist.md
  - docs/v1.5.0/linux-test-checklist.md
---

Decided: rewrote docs/INSTALL-WINDOWS.md and docs/INSTALL.md to reflect packaging/get/install.ps1 single-step Windows install (Get-AgentPartPlan, Start-AgentPart, Remove-AgentTask), install.ps1 -From upgrade, and core/internal/release/move_linux.go (MoveAgentFolders) plus core/internal/release/settingsfile.go (RenameSettingsFile) on Linux; kept 1.4.7 version numbers as placeholders for release.sh. Ruled out: changing the ## Linux command block in packaging/get/README.md because scripts/test_install.py:246 parses it verbatim; leaving windows-agent-part.ps1 or Stop-ScheduledTask TrellisAux in install/uninstall blocks since install.ps1:1192 removes the task. Watch out: checklists W/R in docs/v1.5.0/windows-test-checklist.md and L in docs/v1.5.0/linux-test-checklist.md quote exact messages from install.ps1, packaging/linux/postinst:14, move_linux.go:77-165, settingsfile.go:44, and docs/install/linux-agent-part.sh:127,214 with an empty Result column; neither the checklists nor the 1.4.7 rollback steps in docs/INSTALL.md have been run on live Windows or Linux machines yet.
