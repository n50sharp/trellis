---
title: Mission chat answers its own waiting step and never cross talks
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_f9c19609
cost: { minutes: 25, tokens: 238863 }
id: l-78455387
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/r194_mission_chat.test.ts
  - aux/packages/mission/src/assist/r194_no_cross_talk.test.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/context.ts
  - aux/packages/mission/src/assist/mission_words.ts
  - aux/packages/mission/src/chat/api.ts
---

Decided (v1.1.1 D14, R194): a mission's approvals show only in that mission's Agent Chat. assist/api.ts approvalsForChat finds an approval's mission from approval.mission_id (plan), approvals.open() rows (pending run approvals), the runApprovals singleton, then deps.missionOfApproval (wire_ui_overlord: missions.ts missionOnNode, the live mission whose current run works on the pane's node). No-mission approvals still show in every chat so the helper's own pane approvals are never hidden. Words that answer a waiting step (assist/mission_words.ts missionWordOf: runner/steps.ts replyOf imported, at most 4 words, no question or negation) go through MissionChat.answerWaiting -> steerTask (task.steer, or localSteer for the main machine n-local) before any model: assist.ts codedAnswer (before the R181 queue) and the mission chat POST without to. The waiting task comes from missions.ts waitingStep (the mission's block of kind question, current run only); without that option chat/api.ts falls back to isOwnerQuestion on the task's last progress line. In a mission chat the helper's name prefix is the mission name (deps.missionName), it reads only the tab of deps.missionMachine (nodeOfTask of the current run's running task), refuses pane_act on other nodes and appends 'I cannot see <machine>'s tab right now.' when no read worked. The Overlord chat answers 'That belongs to <mission>'s chat (Talk to -> <mission>)' via missionAbout over deps.liveMissions. Ruled out: a model deciding Retry/Skip (decision 8: code); copying replyOf (would drift from the runner); hiding no-mission approvals in mission chats. Watch out: the Stop words keep their R155 path (endMissionOnStop / stopIfOpen), codedAnswer skips STOP_RE/ENDS_MISSION_RE on purpose. Stop typed in the Overlord chat still closes every approval (cancelAll) because approvals_limit.test.ts pins R113k; scoping it is a follow-up. MissionChat needs the machineName option (missions.ts passes planMachines) or replies name node ids ('n-eff'). sameNode treats 'overlord' and the own node id (mainNode) as one machine.
