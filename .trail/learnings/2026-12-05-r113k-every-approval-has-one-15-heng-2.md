---
title: R113k every approval has one 15 minute limit
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_397b408e
cost: { minutes: 45, tokens: 25982 }
id: l-de8ee953
scope: repo
status: active
replaces: l-92235460
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_r113k.test.ts
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/browser-ext/src/sidepanel_d79.test.ts
  - aux/packages/browser-ext/src/sidepanel_r113k.test.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/approvals.test.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/src/assist/approvals_limit.test.ts
  - aux/packages/mission/src/assist/approvals_period.test.ts
  - aux/packages/mission/src/assist/approvals_r80.test.ts
  - aux/packages/mission/src/assist/assist-panel-r113k.static.test.ts
  - aux/packages/mission/static/assist-panel-r113k.test.mjs
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
  - aux/packages/pane/src/controller/act.test.ts
  - aux/packages/pane/src/controller/act.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/pane/src/controller/act.ts
---

Decided: ONE limit, APPROVAL_LIMIT_MS = 15 min in mission/src/assist/approvals.ts (pane/act.ts APPROVAL_HOLD_MS is the same 15 min; keep them equal). Pane/terminal/plan cards: createChatApprovals.sweep() closes any pending item older than the limit on every messages()/open()/decide() read, and a pane 'timeout'/'expired' notice now ends the card as state 'expired' ('Ran out of time: ...'); R73's reopen-as-late (late flag, onLate on decide) is gone, onLate is kept in the deps type but never called. Run / explore / Watch / Learn rows live in trust/run_approvals.ts, which I do not own, so limitRunApprovals(runs) (assist/approvals.ts) arms one timer per row via runs.onChange and, at the limit, marks the row object in a WeakSet (runApprovalRanOut(row)) and calls runs.cancelTask; the row itself still says 'cancelled', runApprovalMessage maps it to 'expired'. WeakSet keyed on the row, not the id, because ids run:<n> restart per createRunApprovals. wire_learn.ts calls limitRunApprovals on its approvals and turns a denied+ranOut row into RAN_OUT_MESSAGE (E_TIMEOUT for Watch/explore); pane/act.ts ranOutMessage tells the agent 'ran out of time ... not a no'. Stop: cancel()/cancelAll() now also close pending run/Learn rows (they were skipped before) and set stopped:true. Ruled out: a new 'stopped' state value, because aux-node agent_control.test.ts and d42_stop.test.ts (not mine) assert state 'cancelled' after Stop; so Stop = state cancelled + stopped:true + text 'Stopped:'. Chat 'stop' is caught in assist/api.ts handleAssist (STOP_WORD) so it works even with no watch jobs. Panels: assist-panel.mjs and browser-ext sidepanel_api.ts approvalIsOpen/approvalNote/chatPollDelayMs: pending past expires_at is not open (no buttons, no fast poll); poll is pollMs until an approval is open > 1 min, then max(.., 5 s); ended approvals keep nothing polling. Watch out: NOT done because the files are outside owns: mission/src/runner/run.ts #askOwner still says 'Owner did not approve ... not started' when a run approval ran out of time (use runApprovalRanOut(approval) there), and mission/src/chat/api.ts + minionui use their own run-approval mapping that shows 'cancelled'. Test clocks: createChatApprovals takes now + timer; limitRunApprovals takes now/limitMs/timer; the first call per RunApprovals wins (later options are ignored).
