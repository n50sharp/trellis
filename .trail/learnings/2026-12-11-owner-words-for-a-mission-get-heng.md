---
title: "Owner words for a mission get a talk turn in its session, after the coded answers"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_96165ac6
cost: { minutes: 25, tokens: 322688 }
id: l-4d874c42
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/src/runner/mission_session.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/aux-node/src/r205b_owner_words_wiring.test.ts
  - aux/packages/mission/src/runner/r205b_owner_words.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/assist/mission_words.ts
  - aux/packages/mission/src/trust/run_approvals.ts
  - aux/packages/mission/src/runner/steps.test.ts
  - aux/packages/mission/src/runner/run_stuck.test.ts
---

Decided: MissionRunner.steer (mission runner/run.ts) goes: coded answers (bare Stop; #answerCard for THIS task's runApprovals card, reusing assist/api.ts answerByWords, plus skip / change to <text> / stop on an Apprentice ask; Retry/Skip/worked/goto on a paused step) -> MissionSession.busy(): #steerTurn into the running turn -> else #talk: MissionSession.talk -> #talkTurn, a turn on the mission's pane and tools whose answer is a task.progress line. #beforeStep makes the runner wait for MissionSession.talks() before the next step's 3 s pause and before any step starts; the owner's Stop cuts a talk (#cutTalk, MissionSession.dropTalks). Ended tasks stay reachable (#past, 50). A task this machine has NOT received yet still keeps a note (#keepNote, NOT_RUNNING_NOTE; run.test.ts and the early Stop in the hook need it) and planned steps now read it through session.note (R204). steer() does not await the talk, so a page POST returns at once. Ruled out: run.running as 'a turn runs' (it is true during the whole task, also the Apprentice ask, paused question and 3 s pause, where words were steered into an idle session and lost: use MissionSession.busy()). Letting minionui/ui.ts steerMission take words for an ended mission: r196_mission_chat.test.ts pins the 409 and the card kept the route unchanged, so only the overlord's task.steer reaches an ended task. Watch out: while a step waits, #talkReply must end the line with what waits (OWNER_ANSWERS closes a paused question's: findings/consume.ts isOwnerQuestion reads the last line to know the step still waits), and an answer starting with 'Step' is prefixed 'Answer: ' (it is read as the runner's step line). A talk turn is a real agent turn, so a test fake that counts turns must skip trigger 'owner'. A talk about an ended run does not hold the owner's attached tabs (aux-node missions.ts stepTabs.hold wraps only the task's turn).
