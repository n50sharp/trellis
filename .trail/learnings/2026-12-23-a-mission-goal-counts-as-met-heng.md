---
title: A mission goal counts as met only with proof that was really recorded
author: Heng
date: 2026-12-23
branch: sf/trellis-harness/t_a18096df
cost: { minutes: 7, tokens: 86956 }
id: l-e2f42932
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/judge/judge.test.ts
  - aux/packages/mission/src/judge/turn.ts
  - docs/v1.4.7/README.md
---

Decided: judgeMission (aux/packages/mission/src/judge/turn.ts) takes a met row only when its evidence_refs names a finding_id or an evidence ref of this mission's findings (unproven()). Finding ids count because some findings have no picture hash (recordFinding in aux-node/src/overlord_web.ts writes evidence_refs []), so judgingPrompt offers ids too. A row without proof uses the one existing correction turn (proofError()); if the second reply still lacks it, only that row becomes unknown with a plain reason and empty refs, and the mission waits for the owner. No third model call, no check of whether the proof is convincing.

Ruled out: refusing inside parseJudgementReply, because the last attempt must keep the other rows instead of failing the whole reply.

Watch out: one recorded ref is enough, extra unrecorded refs stay on the row. If the first reply lacks proof and the second is unreadable or hits a cap, the mission stays judging with the usual alert and no judgement is appended. The check is only at judging time: finishByItself (turn.ts, and GoalJudge in confirm.ts) trusts rows already on the ledger, and missions without goals still finish with no judge turn.
