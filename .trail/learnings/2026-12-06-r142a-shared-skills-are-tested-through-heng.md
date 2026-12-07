---
title: "R142a: shared skills are tested through the owner's attached tab (read-only commands) or a hidden Kheira pane"
author: Heng
date: 2026-12-06
branch: v1012-learn
id: l-3012220c
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/wire_learn.ts#createSkillArrival"
  - "aux/packages/aux-node/src/wire_learn.ts#readsOnlyCommand"
  - "aux/packages/aux-node/src/wire_learn.ts#createLearnWiring"
  - "aux/packages/mission/src/learn/service.ts#verify"
  - aux/packages/aux-node/src/wire_learn_arrival.test.ts
---

Decided: aux-node wire_learn.ts testPanes now also lists the owner's attached browser-ext tabs, marked tab:true (still skipping tabs being recorded (extRec) or watched/explored). createSkillArrival testPane() picks: a Kheira pane of the origin if open; else, with a tab of the origin, a readsOnlyCommand skill (tool steps all kind 'read' AND no click steps) runs through the tab with OWNER_TAB_PORT (view throws, exec refuses) and verify({stay:true}) so the start page is never loaded; the command itself goes through toolClientFor's nodeToolFetch (sent from the node, no cookies), so the owner's page is untouched. Any other safe skill gets a hidden Kheira pane via deps.openPane (ctl.open trellisOnly, agentId SKILL_TEST_AGENT 'kheira-skill-test', stamp source 'skill_test', not owner_open_app so it is not placed as the owner's) and ctl.close after the run (runOn finally). testAround (site state keeper + api.hold) still wraps every run. tryHeld uses the same pane choice. The sweep's pane signature includes tabs (a newly attached tab wakes 'untested here: app not open' arrivals) but excludes our own hidden panes (set 'ours'), otherwise open/close would re-trigger the sweep forever. Ruled out: auto-opening a hidden pane when no tab and no pane of the app is open (an unreachable or signed-out app would be marked not working; it keeps waiting); letting createSkillTrials (R141 new-skill tests) use tabs: it gets testPanes().filter(!tab). Watch out: an E_UNREACHABLE open keeps its pane (err.paneId) and must be closed; a hidden pane that fails to open puts the skill in 'down' until the open panes change. A hidden pane has its own browser profile: an app that needs sign-in may fail there (marked not working). In the code: wire_learn.ts testPane/runOn/openTestPane, service.ts verify stay.
