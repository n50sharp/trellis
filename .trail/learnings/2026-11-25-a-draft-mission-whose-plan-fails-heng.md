---
title: a draft mission whose plan fails stays draft
author: Heng
date: 2026-11-25
branch: e2e-ui
id: l-3a3b0704
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/plan/turn.ts#planMission"
  - aux/packages/mission/src/store/states.ts
---

watch out, not fixed: planMission (plan/turn.ts) answers a bad or unreachable plan with block(), which asks for draft -> blocked, but MISSION_TRANSITIONS in store/states.ts only allows draft -> planned. The overlord logs 'cannot move a mission from draft to blocked' as a warn and the owner sees a draft that never plans, with no reason. plan.test.ts passes because its fake missions accept the move. Found while the UI flow planner got no E9 marker (e2e009 U2). Fixing it needs a decision: allow draft -> blocked (then blocked -> running is wrong for a plan, so a re-plan path is needed) or keep draft and record the reason on the mission.
