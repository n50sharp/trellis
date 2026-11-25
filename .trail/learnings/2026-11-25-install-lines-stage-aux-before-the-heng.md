---
title: install lines stage aux before the core starts
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_5ddb909e
cost: { minutes: 8, tokens: 46955 }
id: l-f7b9ac5d
scope: repo
status: active
replaces: l-0a78e906
src: agent
touches:
  - packaging/get/install.sh
  - packaging/get/install.ps1
  - scripts/test_install.py
  - core/cmd/trellisd/ctl_stage.go
---

Decided: install.sh and install.ps1 stage the signed aux bundle before the core service starts (not after), so one ledger writer exists at a time; supersedes the earlier 'after the core starts' wording. Watch out: packaging/get/install.sh stage_aux and install.ps1 T178 block; build-deb.sh still ships core only.
core/cmd/trellisd/ctl_stage.go: ctl stage no longer opens a second ledger.Writer when serve holds the ledger (openLedgerShared removed). A second writer reused serve's next seq (ledger.Writer caches headSeq/headHash), so serve's next Append hit the seq primary key and every later serve write failed until restart. The install lines stage aux before the core starts (install.sh / install.ps1); on a running node ctl stage now fails with 'held by a running trellisd serve; stop trellisd serve before running ctl'. Test: ctl_stage_test TestCtlStageStagesAndActivates asserts the refusal with the lock held, then stages after release.
