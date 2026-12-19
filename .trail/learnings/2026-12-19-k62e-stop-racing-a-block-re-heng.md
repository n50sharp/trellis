---
title: "k62e: Stop racing a block re-applies the move"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_fb6a0ec1
cost: { minutes: 28, tokens: 24030 }
id: l-581d8fb9
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/overlord_judge.ts
  - aux/packages/mission/src/store/api.ts
  - aux/packages/aux-node/src/k62e_stop_blocked.test.ts
  - aux/packages/mission/src/store/store.test.ts
  - aux/packages/mission/src/store/projection.ts
  - aux/packages/mission/src/findings/consume.ts
  - aux/packages/aux-node/src/missions_one_run.test.ts
---

DECIDED: a Stop that races the findings consumer ends stopped. The race is proven (red on main: 'appended ev-9 but apply failed: cannot move from running: mission is blocked'): stopRunningMission (overlord_judge.ts) runs cancelAll, the cancelled step is a blocked non-final row, the poll's FindingsConsumer.drive (findings/consume.ts:347) calls store.setState running>blocked OUTSIDE the api queue while Missions.recordLocked (store/api.ts) awaits the stop's ledger append, then projection.change (projection.ts:306) rejects the stale from. Fix 1 (overlord_judge.ts stopRunningMission): re-read the mission after cancelAll; a blocked one with an approval block still refuses (APPROVAL_REFUSAL), a step block ends stopped with the block's line. Fix 2 (api.ts reapplyAfterMove, called from recordLocked): a mission_state_change whose apply fails after the append is treated as done if the store already is at to, else appended AGAIN from the state the store is now in when canTransition allows it. The first event stays on the ledger and replays as skipped (from mismatch), so rebuild equals live (store.test.ts k62e test). RULED OUT: touching consume.ts (it is not changed: the race is only visible because the append is awaited, fixing the api covers every caller); a new 'stopped' state (stopped stays failed with a stop reason); projection.ts move rules. WATCH OUT: if the retry's own append races a second move it still throws E_INTERNAL (not handled, one retry only). Stop on an already-blocked mission (k62e a) already worked on main; its test is a guard, not a fix. claude_login.test.ts (cs1a e) and panes.test.ts (ext- lease) failed once each on Ryzen and passed on the next runs: flaky, unrelated.
