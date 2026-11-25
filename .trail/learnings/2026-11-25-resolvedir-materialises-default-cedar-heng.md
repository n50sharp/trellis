---
title: ResolveDir materialises default.cedar
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_6d86c5f5
cost: { minutes: 7, tokens: 38126 }
id: l-5fe5c300
scope: repo
status: active
src: agent
touches:
  - core/internal/policy/current.go
  - core/internal/policy/current_test.go
---

Decided: Store.Save writes policies.cedar but policy.LoadBundleFromDir reads default.cedar, so ResolveDir (current.go) copies policies.cedar to default.cedar in the stored version dir before returning it; otherwise a restarted node fell back to NoBundle and lost published rules. Watch out: any new loader of version dirs must use the same name. current_test.go now loads through LoadBundleFromDir.
