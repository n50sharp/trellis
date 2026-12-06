---
title: "Changi step 2: a command step with chat words skipped its command; idle step turns are cut off; cap minutes are the step's"
author: Heng
date: 2026-12-06
branch: v1011-changi
id: l-91ed659d
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/run.ts
---

Decided: runner/run.ts #tryStep treats a step as chat-only (agent reply only) ONLY when it names no app way: chatOnlyStep(spec) && !spec.command && no skill hint. 95cffa25 gated skill+direct on !chatOnlyStep, so v1.0.10 step 2 ('run the Aircraft in area command ... Post the result in chat', way_hint command:Aircraft in area) never ran its command and went to an agent turn that sat 10 silent minutes (its 'step N:' progress notes are traces chat/project.ts isTraceLine hides). Decided: #stepTurn wraps every planned step's agent turn: a visible 'Step N of M: still working on it (m:ss so far; last: ...)' line every stepHeartbeatMs (60 s), and no tool step for stepIdleMs (150 s) cancels the turn (#cancelTurn), says so, and returns STEP_IDLE, which #tryStep turns into an unconfirmed agent try (extra try, then the owner's question). It does not wait for the cancelled turn to return. Decided: #runMission's cap line uses run.stepSince (set when 'Step N of M:' is posted, runner clock) for the minutes of a planned step; the single-turn path keeps wall_s/60. The old line said 'after 50 minutes' = missionWallSeconds(5 steps) while the step's own turn limit was missionWallSeconds(1) = 10 min. Ruled out: GEV's commands needing the Live Flights layer (they fetch /api/flights themselves). Reuse: Hermes Agent has no turn-inactivity guard to reuse (only a browser inactivity env setting); pi none. Watch out: idle timers are unref'd and cleared in finally; a turn left running after the cut-off may still emit progress lines.
