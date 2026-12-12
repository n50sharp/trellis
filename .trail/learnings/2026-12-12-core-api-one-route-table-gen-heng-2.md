---
title: "core API: one route table; gen checks its method lists against MethodPermissions"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_1c0f466b
cost: { minutes: 4, tokens: 54704 }
id: l-9be598f6
scope: repo
status: active
replaces: l-67103647
src: agent
touches:
  - core/internal/api/routes.go
  - schema/v1/core-api.json
  - core/internal/api/gen/main.go
  - core/internal/api/gen/main_test.go
---

Decided: core/internal/api/routes.go holds one row per core.v1 method (perms, per-op perms, handler, off text); Server.dispatch is one lookup there, then the Handle-registered MethodFunc, then E_UNAVAILABLE(off) or E_NOT_FOUND 'not implemented in this slice' (unchanged codes). MethodPermissions and OpPermissions are derived from the table because gen and many tests read them (perm order inside a row matters: tests DeepEqual the slices). decodeParams(method, raw, v, mode) with paramsOptional/paramsRequired/paramsStrict replaced decodeParams(broker), decodeBudgetParams, decodePaneParams and the inline unmarshals; decodeBudgetParams stays as a strict wrapper only because fleet.go and gate.go (not N4 files) call it. dispatchTail, dispatchOps, dispatchBroker and redactedFlightRecorder are gone (flight recorder: one handler, redacts when Server.Redact is set). internal/api/gen verifyDispatchCoverage no longer parses api.go for a dispatch switch: it checks every implementedMethods/plannedMethods key is in api.MethodPermissions and no key is in both; root arg kept only because gen/main_test.go calls it. Ruled out: a params-mode field in the route (half the handlers live in fleet.go/gate.go/ui.go/blob.go and decode themselves); moving the nil-subsystem checks into dispatch (stop.* and others validate params first, so a bad call would get a different error); the reverse check 'every MethodPermissions key is in implementedMethods or plannedMethods' (37 methods, e.g. gate.run, telemetry.flight_recorder, live.*, are routed but declared implemented:false in schema/v1/core-api.json; requiring it would change the schema). Watch out: 'implemented' in core-api.json is declared by gen's implementedMethods, not derived from the routes, so a new method must be added there by hand. Strict decode errors now read 'invalid params: <err>' for pane tools too (was '<method>: invalid params: <err>'). routes_test.go pins every method's perms and its answer to absent/null/{}/unknown-field/[] params; regenerate goldenParams only on purpose.
