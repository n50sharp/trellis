---
title: "The fast go check upgrades itself to the full one, and plain go is never shortened"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_915ef722
cost: { minutes: 10, tokens: 134909 }
id: l-92976879
scope: repo
status: active
src: agent
touches:
  - scripts/test_tiers.py
  - aux/scripts/sign-artifact.mts
  - core/internal/envelope/sign_interop_test.go
  - scripts/ryzen_test_lib.py
  - scripts/ryzen-test.sh
---

## Decided
- Two names: asking for go is always the full step (gofmt, vet linux and windows, go test), so existing card checks and the release gate do not change. Asking for go-fast (gofmt on changed core files plus vet linux) lets the runner pick: it becomes go when the change since main touches core, the build tag script, files both sides read, or cannot be told.
- Cannot be told (running on main, no main branch, empty diff) means the full step. Skipping tests by mistake is worse than losing two minutes.
- The pick reuses the lanes of scripts/test_tiers.py, so shared folders (policy, schema, testdata, aux/contracts) run go test.
## Tried and ruled out
- Shortening plain go from the diff: it would change what every written card check means.
- Using the warm tree's last sent commit as the diff base: a core change in an earlier commit of the branch would be skipped.
## Watch out
- One aux file is read by go test: aux/scripts/sign-artifact.mts (core/internal/envelope/sign_interop_test.go). A new go test that reads another file outside core must be added to go_step in scripts/ryzen_test_lib.py.
- Nothing asks for go-fast by itself yet: test_tiers.py and kheira-accept still name go only when core changed.
- The installed ~/trellis-demo/ryzen-test.sh is still an old full copy and does not know go-fast; run scripts/ryzen-test.sh until it is replaced by the wrapper.
In the code: go_step, pick_go, go_fast_script in scripts/ryzen_test_lib.py; scripts/ryzen-test.sh.
