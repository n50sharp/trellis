---
title: "e2e009 UI-flow rig: authkey once, joins land pending"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_bef87b16
cost: { minutes: 1, tokens: 44602 }
id: l-7279d359
scope: repo
status: active
replaces: l-300c7f48
src: agent
touches:
  - core/e2e/e2e009/ui_flow_test.go
  - core/e2e/e2e009/rig_test.go
---

Two facts decide the rig design in rig_test.go joinAndStartMinion and ui_flow_test.go uiInstallLine/uiApprove. (1) handleSetupAuthKey creates pending.authkey with O_EXCL and BuildInstallLine never removes it, so POST /ops/setup/authkey succeeds only once; uiInstallLine tolerates 'already present' for member 2 and still mints a labelled line. (2) default.cedar permit-node-join-invited approves an invited join at once (node active, team shows joined, Approve returns E_CONFLICT), so request_sent -> pending would never be seen. uiJoinAsksPolicy strips that rule from the overlord policy when the UI flow is on; no rule = Cedar ask = quarantine = pending, then POST /ops/setup/approve. Watch out: if the front door refuses and the CLI invite fallback is used with the UI flow on, the join is quarantined and nothing approves it. Egress /egress/<provider> call in U1 still never run live; provider api is anthropic-messages (fake upstream speaks Anthropic SSE).
