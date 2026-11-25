---
title: Windows overlord lane attaches to the installed service
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_660204df
cost: { minutes: 6, tokens: 132182 }
id: l-dbabd78e
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e006/coord_test.go
  - core/e2e/e2e007/coord_test.go
  - core/e2e/e2e007/winov_test.go
  - scripts/e2e007-win.sh
  - core/e2e/e2e007/harness_test.go
---

Decided: the e2e coordinators (e2e006 and e2e007 coord_test.go) got an attach mode (TRELLIS_E2E_COORD_ATTACH_ADMIN/_STATE/_HOST/_SERVICE) so ensure-overlord adopts the install.ps1 -Overlord service via coordNode.svc instead of spawning trellisd; the coordinator never deletes its files. Ruled out: running e2e006 against the e2e007 coordinator (different routes), so the Windows host runs both exes on two ports. Watch out: the Linux minion is a managed trellisd, not LXD; the escalation step only answers what is pending; admin pipe default is trellis-core-admin. Real run is the orchestrator's (O14f).
