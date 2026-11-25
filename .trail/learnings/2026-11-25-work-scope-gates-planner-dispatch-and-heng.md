---
title: "work scope gates planner, dispatch and mode push"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_3359ba4d
cost: { minutes: 3, tokens: 68478 }
id: l-2a47a401
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_trust_overlord.ts
  - aux/packages/mission/src/trust/modes.ts
---

Cause: onlineMinions (mission/src/plan/parse.ts) ignored registry node scopes, and aux-node fleet.ts minionDirectory (dispatch) reuses it, so a node without 'work' was planned onto and sent task.assign; modes.set (mission/src/trust/modes.ts) pushed mission.mode to every task assignee and one node lacking work failed the whole call (lacks scope work). Decided: onlineMinions drops nodes whose scopes array lacks work (one filter covers planner + dispatch directory); resolveAssignee also checks optional MinionInfo.scopes and skip carries reason 'no minion with the work scope can do this step'; ModesDeps.canWork (wired in wire_trust_overlord.ts via fleet.status) skips the push but still stores the mode. Watch out: a row with NO scopes field is kept, because fixtures in unowned tests (fleet.test, main_wiring.test, trust_wiring.test) omit it; real rows carry default scopes. fleet.ts logs its own generic skip message, not the new reason.
