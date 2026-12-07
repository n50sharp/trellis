---
title: "R155: a step waiting for Retry/Skip/Stop blocks the mission; a Stop in a mission's chat always ends it"
author: Heng
date: 2026-12-07
branch: v1013-r155
id: l-7d1d622a
scope: repo
status: active
replaces: l-a5975c16
src: agent
touches:
  - "aux/packages/mission/src/findings/consume.ts#FindingsConsumer"
  - "aux/packages/mission/src/chat/api.ts#MissionChat"
  - aux/packages/mission/src/assist/assist.ts
  - "aux/packages/aux-node/src/missions.ts#stopIfOpen"
---

Cause: the runner's #pause (runner/run.ts) only posts the Retry/Skip/Stop question as a task.progress line and the task stays running, so FindingsConsumer.drive (findings/consume.ts) had nothing blocked and the mission stayed running while it waited for the owner; and a Stop typed in Agent Chat to a machine or the Mission agent went to that agent's model (assist.ts answerTo), which answered 'Stopped - nothing was changed on screen' and never reached the mission. Decided: FindingsConsumer.task treats a task_progress whose text ends 'Reply Retry (...), Skip (...) or Stop (end the mission).' (isOwnerQuestion) as task state blocked, block_reason owner_question@<run_id>, not final; the machine's next progress line (the owner answered) takes task and mission back to running. Its lease renewal is a task_claimed of the SAME run and must not clear it (a claim of another run does). blockOf (plan/resume.ts) shows kind 'question': Continue refused (the step still runs, a Continue would start it twice), Stop allowed (operate.mjs startAvailability). missions.ts stopIfOpen ends a running mission like the Stop button and a blocked one through its block. Two entry points: createAssist stopMission (STOP_RE typed in a mission's chat to a machine, the Mission agent or the helper; the machine's model never sees it; a mission's watch job still takes the Stop first), always a hard stop because that route never reaches a runner; MissionChat.post bare Stop steers the running steps first (the runner ends its own run owner_stopped, which missions_r145_self_steps.test.ts and missions_v1012_stop_names.test.ts assert) and calls stopIfOpen only when no running step heard it (steer failed, or every task is blocked on a cap or an error). Ruled out: stopIfOpen after every steered Stop (it cancels the task first: 'cancelled' replaces owner_stopped and the step's detail is lost); a task_blocked from the runner for the question (MissionChat refuses a Stop to a blocked task and Continue would start it twice); changing the runner (planlearn owns runner/**). Watch out: if pausedQuestion/watchPausedQuestion change their closing words, update OWNER_QUESTION_RE in consume.ts (r155_owner_question.test.ts builds both from the runner).
