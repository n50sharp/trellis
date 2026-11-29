---
title: "Failed plan stays draft and says why; Setting-up reopens a mission's setup (D28, D29)"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_ea82de4f
cost: { minutes: 12, tokens: 248255 }
id: l-668d45cf
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/turn.ts
  - core/internal/events/events.go
  - schema/v1/events.json
  - aux/packages/mission/src/store/store.ts
  - aux/packages/mission/src/store/api.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/static/stage-bar.mjs
  - aux/packages/mission/static/mission-setup.mjs
---

Decided: planMission (aux/packages/mission/src/plan/turn.ts) no longer tries draft->blocked (states.ts only allows draft->planned, so the old block() threw and the owner saw nothing). fail() records mission_updated{plan_error} and calls Missions.say() (a plain overlord mission_msg in Agent Chat), returns {state:'draft'}. plainPlanFailure() turns the technical error into plain words; addressesIn() adds an http(s) address from the objective/text as the mission app when the mission has no apps, before planning. D29: new event kind mission_updated (core/internal/events/events.go, schema/v1/events.json, projection.update, store.updateMission, Missions.update, PATCH /mission/api/missions/<id> in web/routes.ts). Draft/planned only; a planned mission goes back to draft but plan_revision and mission_tasks stay until the next mission_planned replaces them (the next plan is revision+1, old plans stay in the ledger). systems replaces apps on update. plan_error clears on any setup edit or a new plan. Stage bar Setting-up is enabled only for draft/planned and opens mission-setup.html?mission=<id>; the setup page loads that mission (GET /missions/<id>), says 'Save changes', PATCHes all fields (empty lists too, so removals stick) and returns to operate.html?mission=<id>. With no ?mission= and setup complete it opens the mission picked on Operation (GET /selected), not the last draft in storage. Tried/ruled out: widening states.ts with draft->blocked (hides the real problem, changes the state machine); a separate plan-failed event (plan_error on mission_updated is enough). Watch out: the real web service lives in aux-node/src/missions.ts (not in the mission package), so updateMission had to be wired there (it also re-runs the planner after an edit that leaves the mission draft). Tests use the real Missions+MissionStore+planMission, not a fake port (plan_failure.test.ts, web/mission_update.test.ts); the old fakeMissions.record in plan.test.ts had to ignore non-mission_planned kinds. mission.mjs shows plan_error but has no unit test (the page runs on import).
