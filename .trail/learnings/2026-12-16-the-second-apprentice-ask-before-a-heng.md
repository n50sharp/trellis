---
title: The second Apprentice ask before a card can only be removed in openRun
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_6a1e40a5
cost: { minutes: 9, tokens: 101229 }
id: l-47831293
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/card_loop.test.ts
  - aux/packages/mission/src/runner/run_lifecycle.ts
  - aux/packages/mission/src/runner/card_loop.ts
---

## Decided
The double ask (Approve / Deny start ask, then the card's own Approve / Change / Skip / Stop) is NOT fixed on this branch: the fix is a condition in openRun (run_lifecycle.ts), which card t_6a1e40a5 does not own. The fix that was run green on Ryzen: openRun calls cardFor (card_loop.ts) and drops the askBeforeEachStep start ask when the task is a valid card; Operator's once-per-run start ask stays. The diff is in the card's .sf/result.json.

## Tried and ruled out
A fix inside card_loop.ts: run.ts awaits openRun in the task hook before runCard is ever called, so the start ask is already out. Auto-approving it from the card would answer an owner approval in the owner's name.

## Watch out
When the openRun fix lands, also delete the skip line on the test 'Apprentice asks once before a card' in card_loop.test.ts; nothing un-skips it by itself. The start() helper there accepts either order, so the other Apprentice tests pass before and after. After the fix the app pane opens before the owner approves the card, as it already does for planned steps.
