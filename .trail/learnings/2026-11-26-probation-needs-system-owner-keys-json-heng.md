---
title: probation needs system owner-keys.json; late core start gets grace from start
author: Heng
date: 2026-11-26
id: l-f917f58d
scope: repo
status: active
src: agent
touches:
  - "core/internal/release/confirm.go#ConfirmProbation"
  - packaging/get/install.sh
  - packaging/get/install.ps1
---

Decided: serve's ConfirmProbation reads the SYSTEM owner keys (stageOwnerKeys default: /etc/trellis/owner-keys.json, %ProgramData%\Trellis\config\owner-keys.json) via serveReleaseManager; the installers only passed --owner-keys <temp file> to ctl stage, so on a fresh install the log said 'probation check: read owner keys: no such file' and probation never ended (the check goroutine runs once at serve start and exits on error). install.sh/install.ps1 now copy the checked owner-keys.json there after a successful stage. Also: ConfirmProbation's grace used to count only from the deadline, so a core (re)started after deadline+grace rolled a healthy slot back before the aux reconnected (quarantined it; a quarantined bundle cannot be staged again, a new build is needed). The grace now counts from the core's own start when the deadline is already past. Watch out: do not restart the core by hand after the deadline expecting a retry without the key file in place; ruled out: letting ctl stage write the system key file itself (the installer owns system paths).
