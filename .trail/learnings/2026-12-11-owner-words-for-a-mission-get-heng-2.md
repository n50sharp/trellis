---
title: "Owner words for a mission get a talk turn in its session, also when nothing is running"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_96165ac6
cost: { minutes: 23, tokens: 87520 }
id: l-34910fd1
scope: repo
status: active
replaces: l-4d874c42
src: agent
touches:
  - aux/packages/aux-node/src/r205b_owner_words_wiring.test.ts
  - aux/packages/mission/src/chat/task_context.test.ts
  - aux/packages/mission/src/minionui/r196_mission_chat.test.ts
  - aux/packages/mission/src/runner/r205b_owner_words.test.ts
  - aux/packages/mission/src/runner/run_stuck.test.ts
  - aux/packages/mission/src/runner/steps.test.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/src/chat/task_context.ts
  - aux/packages/fleet/src/minion/intake.ts
  - aux/packages/aux-node/src/fleet.ts
---

Decided: MissionRunner.steer (mission runner/run.ts) goes: coded answers (bare Stop; #answerCard for THIS task's runApprovals card, reusing assist/api.ts answerByWords, plus skip / change to <text> / stop on an Apprentice ask; Retry/Skip/worked/goto on a paused step) -> MissionSession.busy(): #steerTurn into the running turn -> else #talk: MissionSession.talk -> #talkTurn, a turn on the mission's pane and tools whose answer is a task.progress line. #beforeStep makes the runner wait for MissionSession.talks() before the next step's 3 s pause and before any step starts; the owner's Stop cuts a talk (#cutTalk, MissionSession.dropTalks). Tasks that ended stay reachable (#remember, #past, 50), also one that never got a run (start denied, app did not open, stopped early: the hook remembers it). minionui/ui.ts steerMission takes words for a mission with no running task (its latest task) and answers 404 for a mission this machine never had. A task the machine has NOT received yet still keeps a note (#keepNote, NOT_RUNNING_NOTE; run.test.ts and the early Stop in the hook need it) and planned steps read it through session.note (R204). chat/task_context.ts buildTaskContext lists a RUNNING task's steps in full, on top of the 1500 limit (R204: the page chat saw 3 cut steps and asked the owner for step 4). steer() does not await the talk, so a page POST returns at once. Ruled out: run.running as 'a turn runs' (it is true during the whole task, also the Apprentice ask, paused question and 3 s pause, where words were steered into an idle session and lost: use MissionSession.busy()). A path for tasks forgotten by a node restart: the page's task lists (WorkRecorder, createTaskTracker) are in memory too, so after a restart the mission is unknown there. Watch out: while a step waits, #talkReply must end the line with what waits (OWNER_ANSWERS closes a paused question's: findings/consume.ts isOwnerQuestion reads the last line to know the step still waits), and an answer starting with 'Step' is prefixed 'Answer: ' (it is read as the runner's step line). A talk turn is a real agent turn, so a test that counts the runner's turns filters out trigger 'owner'. A talk about an ended run does not hold the owner's attached tabs (aux-node missions.ts stepTabs.hold wraps only the task's turn).
