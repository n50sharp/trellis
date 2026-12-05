---
title: "R122 rerun of an ended mission: same mission back to draft, own run, steps become skills"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_d97d2fd5
cost: { minutes: 35, tokens: 409455 }
id: l-5400caa3
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/missions_rerun.test.ts
  - aux/packages/mission/src/web/mission_rerun.test.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/mission/src/web/types.ts
  - aux/packages/mission/static/mission-setup.mjs
  - aux/packages/mission/static/mission-setup.test.mjs
  - aux/packages/tools/src/index.ts
  - aux/packages/tools/src/mission_rerun.test.ts
  - aux/packages/tools/src/mission_rerun.ts
---

DECIDED: (1) store/states.ts allows done|failed -> draft; Missions.rerun (store/api.ts) appends that mission_state_change, so the SAME mission is set up again (no copy) and keeps objective, apps and plan history; plan revision keeps counting up. (2) A run number per mission is counted from the ledger's done|failed->draft moves (aux-node/missions.ts runsOf; startRerun counts at once and preCounted stops the poll counting the same move twice). It feeds PlanToolDeps.runOf: plan/fanout.ts stepKey adds r<run> from run 2 (else the idempotency key m/1 returns the FIRST run's finished task), turn.ts adds a plain 'ran before, prefer the working skills' line, and step results/reports are keyed mission#run (taskRun maps a task to its run). (3) Reports: msg_id report:<id> for run 1, report:<id>:<run> after; buildMissionReport(run, previous) adds ONE 'Since the last run: N of M steps ran by a skill (before ...). It took ... faster/slower ... K new skills saved' line; KanbanProjection keeps every run's report (board.reports) and the card shows the latest. (4) From chat: agent tool mission_rerun (tools/src/mission_rerun.ts) puts a mission_rerun_requested event on the ledger; missions.ts handleRerunRequests finds the mission (id, name, objective), refuses a running one in that mission's chat, and answers each request once (mission_rerun_done) so a restart replay does not rerun twice. From the page: POST /mission/api/<id>/rerun, and updateMission on a done|failed mission reruns first; static/mission-setup.mjs opens an ended mission with a 'saving sets it up again' note. (5) Learning: StepPort.learnBegin/learnEnd/skillResult (runner/steps.ts, run.ts #tryStep). wire_learn.ts stepLearn follows the agent's acts on the pane with the same hookActor recording as Watch/Learn, saves a skill only when the step's done-when was confirmed (name = the step's words, blanks from typed values via service.stop), marks its test working with the new LearnService.markTest (so the planner card, which drops non-working skills, offers it next run); a skill a step ran gets markTest working, or not_working plus the D97 repair hook. RULED OUT: awaiting poll() inside startRerun (it is called from inside pollOnce through handleRerunRequests: the poll waits for itself, deadlock); a bus handler plus loop.ts core hook for the tool (agents.ts and loop.ts are outside this card; the ledger event needs no wiring); starting an Apprentice approval card per live step (the owner approved the plan once, R112c); saving a second skill when the app already has one by that name. WATCH OUT: (a) stage-bar.mjs still enables Setting-up only for draft/planned, so the click from an ended mission's page needs a one-line follow-up there (not in this card's files); (b) wire_trust_overlord createMissionEndPush dedupes per mission id, so a rerun's panes are not closed by the end push (the R111 leftovers sweep still clears them); (c) the agent must opt in to toolset 'missions' for mission_rerun; (d) wire_learn.test.ts 'D73: denied...' fails on main too (not from this card).
Decided (R122 review, orchestrator): stage-bar.mjs setupOpen() enables Setting-up for draft, planned, done and failed, so the owner reaches the set-up-again page from the stage bar, not only via a ?mission= link; mission-setup.mjs already accepts ended missions and saving reruns. Watch out: running/blocked/judging stay disabled (stage-bar.test.mjs D29/R122).
