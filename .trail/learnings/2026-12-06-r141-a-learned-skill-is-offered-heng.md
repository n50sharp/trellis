---
title: "R141: a learned skill is offered only when its test run here worked; new skills are tested right away; delete all with a backup"
author: Heng
date: 2026-12-06
branch: v1011-canvas
id: l-6aefb065
scope: repo
status: active
src: agent
touches:
  - "aux/packages/skills/src/loader.ts#offeredToAgents"
  - "aux/packages/skills/src/learned.ts#learnedSkillsFor"
  - "aux/packages/mission/src/learn/trials.ts#createSkillTrials"
  - "aux/packages/mission/src/learn/delete_all.ts#deleteAllLearned"
  - "aux/packages/mission/src/learn/service.ts#deleteAll"
  - "aux/packages/mission/src/learn/http.ts#handleLearnHttp"
  - "aux/packages/aux-node/src/wire_learn.ts#runDeleteAll"
  - "aux/packages/aux-node/src/wire_learn.ts#backupLearnedSkills"
  - "aux/packages/tools/src/app_learn.ts#appLearnTools"
---

Decided (Cheng R141: skills nobody knows work confuse agents): (1) skills/src/loader.ts loadSkillDir sets Skill.learnedStatus from the 'Test run:' line; offeredToAgents() hides learned skills that are not 'working' from skillIndex, skills_list and learnedSkillsFor (the R125 note), and LearnService.abilities() lists working ones only; the planner already took only working (plan/abilities.ts); wire_learn skillCard no longer counts an untested read command as working. The Learned skills page (svc.list) still shows all with test_words. (2) mission/src/learn/trials.ts createSkillTrials tests every never-tried skill right away, one at a time (read-only first), on a Trellis pane of its app with the saved state put back; risky ones are only marked via verify(id,''); waits while busy (mission step via wire_services busy, recording, Learn API, step recording); arrivals are left to createSkillArrival; LearnService onSaved and a 30 s re-read catch skills saved straight into the store (use source code). After a run, mergeNearCopies for that app. (3) saveSteps: a near-copy of a WORKING skill is not saved (keepWorking adds the name as alias); of another one it replaces its steps (updateObjective, test cleared). (4) LearnService.deleteAll refuses without deps.backup, backs up first (wire_learn backupLearnedSkills: whole folders + skills-share/arrival json + manifest under <state>/learned-skills-backup/<time>/), archives each, share.forget(id, scope); delete_all.ts adds SkillSync.forgetAll() on the overlord (nodeSkillSync) so the realm removes every skill everywhere. Agent Chat: app_learn action delete_all -> wl1 hint -> run approval card; orchestrator: POST /mission/api/learn/skills/delete-all with confirm 'delete all learned skills'. Ruled out: a page button (Cheng: agents do the work); a rate-limited background loop. Watch out: agent-runtime reads @trellis/skills, so (1) reaches agents only once skills/ is built into the runtime; 'may change data' skills never become working by a test run, only by a mission run (stepLearn/used markTest). Reuse: Hermes skills_hub/skill_manage backup-before-change and the run-approval card of D77.
