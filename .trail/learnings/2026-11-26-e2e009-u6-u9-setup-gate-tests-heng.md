---
title: e2e009 U6-U9 setup gate tests
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_c59eda7b
cost: { minutes: 5, tokens: 95033 }
id: l-2a82861a
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/ui_setup_test.go
  - core/e2e/e2e009/ui_flow_test.go
  - core/e2e/e2e009/rig_test.go
  - core/e2e/e2e009/helpers_linux_test.go
---

Added ui_setup_test.go (U6 gate, U7 restart, U8 new mission and reset, U9 minion pages on 127.0.0.1:4480), wired in uiFlow after U5. Decided: the rig is already set up by U1-U5, so U6 makes it fresh with POST /mission/api/flow/reset {confirm:reset} instead of a second rig; U8 walks the flow back to operate at its end (walkToOperate) so later code sees a set-up overlord. Watch out: flow/finish, flow/reset and the minion 4480 pages did not exist in the tree when this was written, so the endpoint shapes (409 {error:{code,message}}, 400 without confirm, setup record file name containing 'setup' in aux-state, minion routes mirroring /mission/api/flow and /welcome) come from the card, not code; fix the test, not the app, only after the live run shows a real mismatch. Also: ownerJSON follows redirects, so the gate checks use ownerRaw (no-redirect client). Vet only proves compile; the live run is the orchestrator's.
