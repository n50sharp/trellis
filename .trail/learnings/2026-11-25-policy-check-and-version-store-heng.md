---
title: policy check and version store
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_0c579a5f
cost: { minutes: 5, tokens: 64210 }
id: l-63010dbb
scope: repo
status: active
src: agent
---

Check(stateDir,req) kept the T169 stub signature because api/tail.go (not owned) calls it; the packaged dir comes from policy.PackagedDir (default 'policy'), trellisd main must set it (left for T179/main wiring); CheckIn(req,dir) is the pure form. RunGolden flags decision, hardline and reasons mismatches; broad engine reuses eng's schema via eng.active. Store version 0 is the packaged dir (default.cedar), never written; Save does not set current (T179 calls SetCurrent). In policy/{golden,check,versions}.go.
