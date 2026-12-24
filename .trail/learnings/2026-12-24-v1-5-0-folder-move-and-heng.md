---
title: "v1.5.0 folder move and installer: what the review changed in the design"
author: Heng
date: 2026-12-24
branch: main
cost: { minutes: 150 }
id: l-579f4065
scope: repo
status: active
src: agent
touches:
  - core/internal/release/release.go
  - core/internal/boot/boot.go
  - core/internal/release/confirm.go
  - auxiliary/packages/mission/src/voice/assets.ts
  - core/internal/accounts/accounts.go
  - core/cmd/trellisd/main.go
  - packaging/get/install.ps1
  - packaging/get/install.sh
  - scripts/test_install.py
  - scripts/v150_cards.py
  - docs/install/linux-agent-part.sh
---

Decided, in docs/v1.5.0/ax13-linux-folders.md and docs/v1.5.0/ax0-installed-folder-and-installer.md, because an independent review proved eight faults in the code paths the designs relied on. (1) A banned bundle is refused only while another slot is active (core/internal/release/release.go:316-319): with nothing active after a failed first trial (release.go:574-590) the same bundle must be accepted when the installer is run again. (2) The core starts trellis-aux.service at every start when the unit is enabled and not active, with no memory of who stopped it: trellis-boot restarts a core that died (core/internal/boot/boot.go:87-142) and nothing else would start a unit stopped by systemctl stop, so the new bundle would be banned for no fault (core/internal/release/confirm.go:100-102). (3) Starter 2 exports TRELLIS_AUX_STATE and TRELLIS_AUX_CONFIG: the voice folder ignores --aux-state (auxiliary/packages/mission/src/voice/assets.ts:114-130), in 1.4.7 too. (4) Going back to 1.4.7 by hand on Linux brings back state and settings only; the slots stay aside because Stage refuses an older version (release.go:301-312). (5) A reserved name (con, nul, prn, com1) is refused in accounts.Create (core/internal/accounts/accounts.go:256), not in ValidateName (accounts.go:139), which also runs on list, launch and remove. (6) The Windows installer requires the agent part on a system install only: trellisd ctl refuses a caller who is not Administrator (core/cmd/trellisd/main.go:122), and a user install is the default (packaging/get/install.ps1:54). (7) install.ps1 -From with no join line upgrades a machine that has a pin; without that the installer stops with a usage error (install.ps1:256) and no upgrade way moves the folder on a minion.

Ruled out: moving anything on a Linux user install (ctl stage fails there, packaging/get/install.sh:227-234, so the folder is never made); comparing file lists after a rename; a doctor check for the folder names; renaming an unused old folder aside; a sandbox rule for /run/trellis/auxiliary (nothing binds there); one card for the reserved names in both languages (go plus mission plus aux-node in one gate line passes 600 s on a retry).

Watch out: (1) every file in core/e2e/e2e009 starts with go:build e2e and privileged, so the gate's vet with scripts/go-tags.sh never compiles them; add a vet with the two extra tags (about a minute on the Linux box). (2) scripts/v150_cards.py sets P = "aux/packages" while the source folder is auxiliary/, so its check for nested test files matches no path and guards nothing. (3) scripts/test_install.py:337-343 checks exact words of install.ps1 and runs only at the merge (scripts/ci.sh:77): an installer card must own it and run it. (4) A design that marks "Works" in a table of mixed versions needs each row checked against the code of the OLD version as well as the new one: three of the eight faults were in rows where only the new code had been read.
