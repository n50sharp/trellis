---
title: "One E_* spelling per error code; core comments carry no card ids"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_d61889b8
cost: { minutes: 14, tokens: 290326 }
id: l-e31537da
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/ctl_ops.go
  - core/cmd/trellisd/ctl_secret.go
  - core/cmd/trellisd/ctl_secret_test.go
  - core/cmd/trellisd/doctor_checks.go
  - core/cmd/trellisd/fleet.go
  - core/cmd/trellisd/fleet_s7_test.go
  - core/cmd/trellisd/lock_unix.go
  - core/cmd/trellisd/lock_windows.go
  - core/cmd/trellisd/main.go
  - core/cmd/trellisd/pane.go
---

Decided: errs keeps only the E_* constants (same text as the wire code, greppable from TypeScript); the CamelCase alias block in core/internal/errs/errs.go is deleted and all 965 uses were rewritten with gofmt -r 'errs.EBadRequest -> errs.E_BAD_REQUEST' per alias (gofmt -r sees every build tag, so windows and e2e/privileged files were covered). Go comments in core/** no longer carry card ids (T###, R###, D##, C##, t_xxxxxxxx), 'vX.Y.Z NN:' tags, 'Review t99' or 'sprint N' history; the sentence that says WHY stays. Spec pointers that name a document (specs/00N-.../spec.md, docs/spec/..., docs/78-v110-design.md, 'spec 013 design decision 5') were kept on purpose: they say where the contract lives, they are not card ids. Ruled out: a pure regex pass - first try also ate '(0)', 'Token(0)', 'S1:' scenario labels and 'DefaultClient()' because glue words like digits and 'and/to' matched; the final pass only strips parentheticals whose every part is a card id, then a hand-written list handled the rest. Watch out: the card's proof command 'git diff -U0 | grep -vE comment-lines' still prints ~194 code lines, because trailing comments sit on code lines (e.g. routes.go table rows); the real proof that nothing but comments changed is a go/scanner token-stream comparison (comments skipped) of every changed file against the previous commit: 0 files differ. Only test that reads a .go source file is cmd/trellisd/doctor_coexist_test.go (asserts no neighbour names in doctor_coexist.go); no comment it asserts was touched. New code must use errs.E_NOT_FOUND style names; errs.ENotFound no longer compiles.
