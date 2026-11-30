---
title: "e2e009 trust modes follow R73: one mission per mode"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_22cc58b3
cost: { minutes: 1, tokens: 4739 }
id: l-9946c44c
scope: repo
status: active
replaces: l-1f6b8a77
src: agent
touches:
  - core/e2e/e2e009/trust_modes_test.go
  - aux/packages/aux-node/src/missions.ts
---

Decided: after R73 (approval per run, never per act) the live trust-mode subtests M1-M4 in core/e2e/e2e009/trust_modes_test.go changed shape. Each of M1 Apprentice, M2 Operator, M3 Supervisor creates its OWN mission (trustMission(t, mode): create, wait for plan, POST /mission/api/<id>/mode, then /start), because a mission's tasks all start at Start and the per-run approval happens before the first act, so one mission cannot show three modes. Choosing the mode before Start is deliberate: it is the case the overlord cannot push (no task rows yet) and it only works because fan-out stamps the mode on every task body (aux-node/src/missions.ts planDeps.modes). M1 asserts every task waits on ITS minion's page (GET /mission/api/minion/run-approvals via rig.minionHTTP, whose return order is code, location, body), has no pane_action before approval, the overlord chat has the 'Waiting for the owner's approval' line, then approves on the minion and expects mode_advisor ok acts. M2/M3 assert no run approval on either minion, no order card, acts with rule mode_operator / mode_supervisor; M3 keeps the human take-over (lease) part and uses trustScript.rearm('m3b') because the m3b gate is opened for M1/M2. Removed: advisor_draft/drafted, recommendation done and steer, operator_confirm order card, operator_fallback and the SOP skill (R73: no new allow-lists); the audit no longer requires an 'orders' category. Tried and ruled out: switching the mode on one mission after Start (the tasks have already passed the approval hook). Watch out: this file has build tags e2e && privileged and does NOT run in accept; it was only vetted (go vet -tags 'e2e privileged' ./e2e/e2e009/) and has not been run on the LXD rig, so the first live run may need tuning (chat line wording, run-approvals JSON fields id/mission_id/task_id/state).
