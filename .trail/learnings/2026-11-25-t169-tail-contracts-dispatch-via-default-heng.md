---
title: "T169 tail contracts: dispatch via default branch, test tables edited"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_a4b4f792
cost: { minutes: 15, tokens: 208471 }
id: l-0d9d54aa
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/config.ts
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_tail_minion.ts
  - aux/packages/aux-node/src/wire_tail_overlord.ts
  - aux/packages/fleet/src/index.ts
  - aux/packages/fleet/src/minion/index.ts
  - aux/packages/fleet/src/minion/update.ts
  - aux/packages/mission/src/backup/api.ts
  - aux/packages/mission/src/backup/index.ts
---

Decided: the five spec 013 core methods (policy.check, policy.versions, release.apply, backup.run, backup.status) are routed from the default branch of Server.dispatch (api.go) into api/tail.go dispatchTail, NOT as switch cases: gen/main.go verifyDispatchCoverage demands every case in implementedMethods, and gen is not ours, so core-api.json shows them implemented:false with empty params until T189 flips them. Server gets Tail TailConfig {StateDir, Release, OwnerKeys, Restart}; main.go fills StateDir and Restart (cancel of a derived serve ctx = clean exit); Release and OwnerKeys stay nil until T175 builds them. Hard-coded test tables had to change though not owned: events_test.go exportedConsts and fleet/kinds_test.go want-table. Doctor: checkCoexist returns (check, shown) and doctor.go appends only when shown, so existing 3-check pins hold. mission createRollout clashes with changes.createRollout so updates.* is exported namespaced. Watch out: first-party core non-test code is ~300 lines, over the 80 cap, because the contract types (CheckRequest, Manifest, ApplyResult) are final shapes. fleet.ts intake pause holds task.assign payloads in memory until resume.
T169 added note, rollback_of, golden, files (policy_published) and result, error (policy_applied) to schema/v1/events.json; audit.PolicyVersion (core/internal/audit/audit.go) must carry them too or audit_test TestEachKindRoundTrips fails (it checks every spec field is present at top level). Fields have no omitempty on purpose; unset ones are written as empty string / null. Caught at orchestrator merge, not by the card's accept line (it did not run ./internal/audit): watch out - a wave-0 contracts card that adds payload fields must run the audit package tests.
