---
title: "v1.5.0 ax0: installed agent folder move and one-step Windows install (design)"
author: Heng
date: 2026-12-24
branch: main
cost: { minutes: 150 }
id: l-4e1d8667
scope: repo
status: active
src: agent
touches:
  - core/internal/release/release.go
  - core/cmd/trellisd/serve_proc.go
  - core/internal/boot/boot.go
  - core/internal/backup/backup.go
  - packaging/get/install.ps1
  - docs/install/windows-agent-part.ps1
---

Decided (design docs/v1.5.0/ax0-installed-folder-and-installer.md, not built yet): one rule picks the slots folder, new name if it holds state.json, else the old name if it holds state.json, else the new name. Only three core lines build that path: core/internal/release/release.go:141 (NewManager), release.go:199 (ReadStatus) and core/cmd/trellisd/serve_proc.go:65 (activeAuxSlot); core/internal/install/isolation.go:44 builds it for the admin helper. The starter asks the core (a new 'trellisd ctl slot-dir'); a 1.4.7 core exits 2 on an unknown ctl word (core/cmd/trellisd/main.go:147-150) and the starter then uses the old rule. Only the Windows installer renames the folder, with everything stopped, after it wrote the new starter and removed a trellisd.lkg older than 1.5.0.

Ruled out: a rename or a copy by the new core at its first start. An update from the Overlord is run by the OLD core, which stages the new bundle into the old folder (core/internal/release/apply.go:63-83), the starter files are never replaced by an update, and trellis-boot can put the 1.4.7 core back weeks later because trellisd.lkg stays until the next core update (core/internal/boot/boot.go:114-127, :166). A 1.4.7 core that finds no old folder makes an empty one (release.go:142-150) and no agent starts. A link called aux was ruled out too: the name stays.

Watch out: (1) on Linux the agent state /var/lib/trellis/aux/state sits INSIDE the slots folder (docs/install/linux-agent-part.sh:27), so never rename that folder whole. (2) A backup is a folder tree with real folders aux/config and aux/state (core/internal/backup/backup.go:80-81, :385-390); restore has no manifest version check and copyTree skips a missing folder silently (backup.go:552-555). (3) Nine Windows defaults name a folder called aux that no installed machine has (for example core/internal/backup/restore.go:271, backup.go:143); the real ones are auxconf and auxstate, passed by the starter (docs/install/windows-agent-part.ps1:67). (4) packaging/get/install.ps1 never stops or restarts the task TrellisAux and never renews node.exe; a failed stage is one printed line (install.ps1:396, :406, :413). (5) The core line budget is at its ceiling (scripts/core_size_budget.json), so installer work belongs in PowerShell.
