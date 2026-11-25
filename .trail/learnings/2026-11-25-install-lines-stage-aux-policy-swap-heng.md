---
title: install lines stage aux; policy swap and publish events unwired
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_5ddb909e
cost: { minutes: 9, tokens: 72561 }
id: l-0a78e906
scope: repo
status: active
replaces: l-49c77804
src: agent
touches:
  - packaging/get/install.sh
  - core/cmd/trellisd/ctl_stage.go
  - scripts/release.sh
  - packaging/get/install.ps1
---

Decided: install.sh and install.ps1 now stage the signed aux bundle after the core starts (stage_aux / the T178 block), so an installed node has aux. build-deb.sh still ships core only. Still unwired at T178 time: policy.Engine.Swap has no caller besides NewEngine, and audit.Recorder.PolicyPublished/PolicyApplied are called only by audit_test.go (T170/T179 wire them). Touches packaging/get/install.sh, install.ps1.
