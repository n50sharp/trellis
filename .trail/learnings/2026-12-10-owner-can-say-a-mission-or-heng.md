---
title: "Owner can say a mission or step worked in its chat; the step's recording is held for that word"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_5562e660
cost: { minutes: 28, tokens: 316659 }
id: l-5f7e2705
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/judge/confirm.ts
  - aux/packages/mission/src/web/types.ts
  - aux/packages/mission/src/assist/mission_words.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/steps.ts
  - aux/packages/aux-node/src/r195_owner_confirm.test.ts
  - aux/packages/mission/src/runner/r195_owner_confirm.test.ts
  - aux/packages/mission/src/runner/r122_learn.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

## Decided
- R195 (v1.1.1 D19): words in a mission's chat are code, not a model: 'the mission is done' / 'mission successful' / 'it worked' -> missionWordOf 'done' -> aux-node missions.ts ownerConfirm; 'step 4 worked' / 'step 4 is done' -> 'worked:4'; 'go to step 5' -> 'goto:5'. The runner's word list stays in runner/steps.ts replyOf (+ stepNamedIn, MISSION_DONE_RE); assist/mission_words.ts only maps it.
- ownerConfirm: answer a waiting step 'step N worked' FIRST (so the runner learns from it), then taskCanceller cancelAll, blocked->running->judging, then judge/confirm.ts GoalJudge.ownerConfirm: ONE mission_goal_confirmed {verdict: met, way: owner, outcome: done}; JudgementBook.apply treats a confirm carrying a verdict like an override of every row. With no judgement yet it writes the owner's own mission_goal_judgement first (store only allows judging->done). Report verdict: 'Objective met (confirmed by the owner).'
- Runner: holdLearnForOwner (set only in missions.ts localMissionRunner) keeps an unconfirmed try's learnBegin token open (Tried.held) through the agent-only extra try until the paused question is answered; 'worked' -> #endHeld(true) (wire_learn stepLearn.end saves + markTest working), every other answer/stop/supervisor/doubt -> #endHeld(false). Step result gets by_owner and the journal a step_try outcome confirmed (plan_journal takes back the refusal).
- A step the owner skipped is never made done: steer answers workedNotWaitingLine; journalOwnerConfirmed skips skipped/watch results and only adds steps that were not fully confirmed (unconfirmed or doubt).
- The mission chat POST path (chat/api.ts, not owned) is covered by OwnerWordsChat extends MissionChat in missions.ts: ownerConfirm runs before super.post so answerWaitingNow finds nothing waiting.

## Tried and ruled out
- Always deferring the learn end: breaks r122_learn.test.ts (expects end(false) while paused) - hence the opt-in option.
- Releasing the first try's token before the extra try: the extra try is agentOnly and never calls learnBegin, so nothing was left to keep at the pause (Ryzen run failed on that).

## Watch out
- Every line said while a step waits MUST contain OWNER_ANSWERS word for word: findings/consume.ts isOwnerQuestion keys the mission's question block on it; drop it and the chat words stop reaching the step.
- A late judge turn (judgeMission still running when the owner confirms) still appends its judgement; the book then shows it but the mission stays done.
- Watch-step pauses treat worked/goto like Retry (a watch cannot be owner-confirmed).
