---
title: "core API: one route table, gen still reads the old dispatch switch"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_1c0f466b
cost: { minutes: 31, tokens: 250691 }
id: l-67103647
scope: repo
status: active
src: agent
touches:
  - core/internal/api/routes_test.go
  - core/internal/api/routes.go
  - core/internal/api/api_test.go
  - core/internal/api/api.go
---

Decided: core/internal/api/routes.go holds one row per core.v1 method (perms, per-op perms, handler, off text); Server.dispatch is one lookup there, then the Handle-registered MethodFunc, then E_UNAVAILABLE(off) or E_NOT_FOUND 'not implemented in this slice' (unchanged codes). MethodPermissions and OpPermissions are derived from the table because gen and many tests read them (perm order inside a row matters: tests DeepEqual the slices). decodeParams(method, raw, v, mode) with paramsOptional/paramsRequired/paramsStrict replaced decodeParams(broker), decodeBudgetParams, decodePaneParams and the inline unmarshals; decodeBudgetParams stays as a strict wrapper only because fleet.go and gate.go (not N4 files) call it. dispatchTail, dispatchOps, dispatchBroker and redactedFlightRecorder are gone (flight recorder: one handler, redacts when Server.Redact is set). Ruled out: a params-mode field in the route (half the handlers live in fleet.go/gate.go/ui.go/blob.go and decode themselves, so the field would be decoration); moving the nil-subsystem checks into dispatch (stop.* and others validate params first, so a bad call would get a different error). Watch out: internal/api/gen verifyDispatchCoverage parses api.go for a (*Server).dispatch switch and its case labels to cross-check implementedMethods; with the table it fails ('dispatch not found') although the generated schema is byte-identical. It needs gen/main.go changed (check implementedMethods/plannedMethods against api.MethodPermissions instead of the AST). Strict decode errors now read 'invalid params: <err>' for pane tools too (was '<method>: invalid params: <err>'). routes_test.go pins every method's perms and its answer to absent/null/{}/unknown-field/[] params; regenerate goldenParams only on purpose.
