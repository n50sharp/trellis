---
title: e2e009 fleet tail subtests
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_d6b9a978
cost: { minutes: 9, tokens: 190634 }
id: l-c0a44f4f
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/testdata/coexist.json
  - core/e2e/e2e009/testdata/mission.json
  - core/e2e/e2e009/testdata/rules-draft.json
  - docs/e2e009.md
  - scripts/e2e009-win.sh
  - scripts/e2e009.ps1
  - scripts/e2e009.sh
  - core/e2e/e2e009/fleet_tail_test.go
  - core/e2e/e2e009/trust_modes_test.go
  - core/e2e/e2e009/scenarios_test.go
---

F1 to F6 live in fleet_tail_test.go after TrustModes; the tail mission (testdata/mission.json tail block, markers f1/f3 plus fplan) is its own third mission with gated scripted turns (tailScript in mission_test.go reply hook). Guessed, not verified live (O14e): doctor --core-config flag, ledger.verify result shape, fleet.send/blob.put on the core aux socket via callBoxRPC, rollout sig file name (release.sh writes aux-<os>-<arch>.sig.json but rollout.ts reads <tar>.sig.json: test writes both), traces attributes as a JSON map. Rollout includes the overlord, whose aux restarts: the POST is run in a goroutine and tolerated to drop; polls decide. Watch out: gate.wait holds a turn up to 4 min inside a model call and agent wall_s is 240, so keep F1/F2 short before F3 opens f3.
