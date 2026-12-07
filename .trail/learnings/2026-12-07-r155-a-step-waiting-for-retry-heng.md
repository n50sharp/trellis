---
title: "R155: a step waiting for Retry/Skip/Stop blocks the mission; a bare Stop ends the mission"
author: Heng
date: 2026-12-07
branch: v1013-r155
id: l-a5975c16
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/findings/consume.ts#FindingsConsumer"
  - "aux/packages/mission/src/chat/api.ts#MissionChat"
  - aux/packages/mission/src/assist/assist.ts
  - "aux/packages/aux-node/src/missions.ts#stopIfOpen"
---

R155 (Changi run1 effibit01, run3 Ryzen, 7 Dec). Root causes: (1) the runner's #pause (runner/run.ts) only posts the Retry/Skip/Stop question as a task.progress line; the task stays running, so findings/consume.ts FindingsConsumer.drive had nothing blocked and the mission stayed 'running' while it waited for the owner. (2) The owner's Stop typed in Agent Chat to a machine or the Mission agent went to that agent's model (assist.ts answerTo), which answered 'Stopped - nothing was changed on screen'; never to the mission. In the mission chat (chat/api.ts MissionChat.post) a bare Stop only steered the runner and a Stop to a step that no longer ran was refused (E_CONFLICT). Decided: FindingsConsumer.task treats a task_progress whose text ends 'Reply Retry (...), Skip (...) or Stop (end the mission).' (isOwnerQuestion) as task state blocked, block_reason owner_question@<run_id>, not final; the machine's next progress line (the owner answered) takes the task and the mission back to running. Its lease renewal is a task_claimed of the SAME run and must not clear it (consumer keeps the row when the run id matches; a claim of another run clears it). blockOf (plan/resume.ts) shows it as kind 'question' (Continue refused: the step still runs, so a Continue would start it twice; Stop allowed; operate.mjs startAvailability). missions.ts stopIfOpen (a running mission is stopped like the Stop button; a blocked one through its block) is wired to MissionChat.stopIfOpen (bare Stop, also to one agent or to a step that already stopped) and to createAssist stopMission (STOP_RE in a mission's chat, machine, Mission agent or helper; a mission's watch job still takes the Stop first). Ruled out: a new task_blocked from the runner for the question (a blocked task is refused steer/Stop by MissionChat and Continue would start it twice); changing the runner (planlearn card owns runner/**). Watch out: if pausedQuestion/watchPausedQuestion change their closing words, update OWNER_QUESTION_RE in consume.ts (r155_owner_question.test.ts builds both from the runner).
