---
title: "aux bundle staging: one ledger writer"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_5ddb909e
cost: { minutes: 9, tokens: 1042 }
id: l-37239596
scope: repo
status: active
replaces: l-0b76a9ff
src: agent
touches:
  - core/cmd/trellisd/ctl_stage.go
  - core/cmd/trellisd/ctl_stage_test.go
  - packaging/get/install.sh
---

The install lines (packaging/get/install.sh, install.ps1) stage the signed aux bundle BEFORE the core service starts. ctl stage (core/cmd/trellisd/ctl_stage.go) never opens a second ledger.Writer: with serve running it refuses ('held by a running trellisd serve; stop trellisd serve before running ctl'). The old openLedgerShared fallback was removed because a second writer reuses serve's next seq and breaks every later serve append.
