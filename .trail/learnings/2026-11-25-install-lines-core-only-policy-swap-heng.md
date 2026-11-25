---
title: install lines core only; policy swap and publish events unwired
author: Heng
date: 2026-11-25
branch: main
id: l-49c77804
scope: repo
status: active
src: agent
touches:
  - packaging/get/install.sh
  - packaging/get/install.ps1
  - packaging/linux/build-deb.sh
  - "core/internal/release/release.go#Manager.Stage"
  - "core/internal/policy/policy.go#Engine.Swap"
  - "core/internal/audit/audit.go#Recorder.PolicyPublished"
---

Watch out: the product install lines install the CORE only. build-deb.sh ships trellisd, trellis-boot, the policy bundle and the unit; install.sh and install.ps1 never stage an aux bundle, so a node set up from the install line has no aux (no agents, panes or /mission/) until something calls release.Manager.Stage. Every e2e runner does that by hand (e2e009 rig_test.go stageAuxBundle009 + Manager.Stage; e2e009-win.sh tars aux and runs pnpm install on the host). Do not assume an installed node has aux; spec 013 card T178 adds the signed aux bundle to release.sh and 'trellisd ctl stage' to both installers. Also unwired so far: policy.Engine.Swap has no caller besides NewEngine (serve loads the bundle once from --policy), and audit.Recorder.PolicyPublished / PolicyApplied are called only by audit_test.go; spec 013 T170/T179 wire them (check, versions, publish route, minion apply).
