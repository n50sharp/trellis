---
title: regress-desktop waits for planned and approves plan once
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_1c5bde1c
id: l-de8982e2
scope: repo
status: active
src: agent
touches:
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/analyse.py
  - aux/packages/aux-node/src/plan_self.ts
---

Decided: In scripts/regress-desktop/driver.py, send planner fields (objective, apps, systems, machines, plan_style, sub_objectives, roles via build_create_body), wait in PLANNING_STATES (empty, draft, planning) up to PLAN_TIMEOUT_S (120 s, overridden by REGRESS_PLAN_TIMEOUT or module attr) or until plan_error is set, approve pending plan approvals for this mission only via POST /mission/api/assist/approval once per request_id (is_plan_approval_for), and only POST /start if still planned with no pending plan approval. Never-planned missions write status 'never_planned' (stopped_by_harness=False, reason 'stuck in <state> after <N> s[: <plan_error>]') without calling /start or /stop; scripts/regress-desktop/analyse.py scores that FAIL (not STOPPED) and adds a fails line. Ruled out: (1) Blindly approving all pending approvals in /mission/api/assist — would approve unrelated/expired/action/foreground asks and violate the deny rules. (2) Using REGRESS_MACHINE=overlord — verified on Ryzen (m-01MAA290661RSE0TMS5VTJRFYG, m-01MAA44VX72MZSJXYVMH4BSXY3) that the planner rejects 'overlord' with plan_error 'overlord is not online, and you picked it for this mission.' because aux/packages/aux-node/src/plan_self.ts:21 adds the overlord row under its node_id and capabilities ['host:<hostname>'], not role 'overlord'; use host name NGOM-RYZEN5800X. Watch out: (1) Live n1 on Ryzen with NGOM-RYZEN5800X (m-01MAA4BQ32KWJ8ZDNESKGZRQAR) left draft, got plan_approve HTTP 200 and entered running, then fell back to steps because offline trellis-m-trellis-demo-mn did not answer the version check, dispatched task 01a29446-ace7-70be-9d11-252542ee1699 to capability:desktop with no runner picking it up, and timed out STOPPED (425 s, Stop HTTP 200, model=null). That downstream fallback/dispatch is NOT fixed by this card. (2) docs/v1.4.0/cu12c/ is outside owns:, so repro and live logs are stored under ~/.cache/regress-desktop/cu12c-repro-20261220T162151Z and cu12c-live-20261220T162535Z. (3) Passing both apps (desktop:notepad) and systems (Notepad) creates two apps entries on the mission because store/api.ts:162 appends systemsToApps.
