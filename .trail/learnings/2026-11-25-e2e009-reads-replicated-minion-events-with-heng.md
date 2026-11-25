---
title: e2e009 reads replicated minion events with filter.imported
author: Heng
date: 2026-11-25
branch: main
id: l-b51a97bd
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/harness_test.go
  - core/e2e/e2e009/scenarios_test.go
---

Decided: run.missionEvents on the overlord box appends e9Rig.boxLedgerImported (ledger.read filter.imported, paged by import_seq), because since the replication change ledger.read without filter returns the node's own events only; minion kinds (pane_observed, pane_action, mission_recommendation, approval_*) exist on the overlord only as imported events. M1's 'two screenshot observations on the overlord ledger' timed out on that alone (the events were there: 6 pane_observed imported from the m1 minion). dumpEvidence now also prints the overlord's imported kinds per origin, every pane_observed payload and the journald tail of trellis-aux (/var/log/trellis/aux.log was empty). Watch out: overlord-only kinds are unaffected (minions never write mission_created), so the extra read does not double count.
