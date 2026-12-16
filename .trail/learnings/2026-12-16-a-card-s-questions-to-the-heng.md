---
title: "A card's questions to the owner take their answer from the mission session's talk"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_6a1e40a5
cost: { minutes: 17, tokens: 220987 }
id: l-de161249
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/card_sensitive.test.ts
  - aux/packages/mission/src/runner/card_loop.test.ts
  - aux/packages/mission/src/runner/card_loop.ts
  - aux/packages/mission/src/runner/run_lifecycle.ts
  - aux/packages/mission/src/runner/step_loop.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/findings/consume.ts
  - aux/packages/mission/src/runner/steps.ts
  - aux/packages/mission/src/trust/run_approvals.ts
  - aux/packages/mission/src/runner/mission_session.ts
---

## Decided
A mission card asks through runner/run_lifecycle.ts askPaused (Apprentice before the card; Apprentice and Operator on needs_info and on a gate still unmet after the rework). run.ts steer() hands askPaused only the words replyOf knows (Retry/Skip/Stop); "Approve", "change to ...", "Accept" and a free-text answer go to MissionSession.talk. So runner/card_loop.ts askCard wraps session.talk for as long as its question waits, takes the words its Question.read accepts and passes the rest on as a talk turn. A longer message that only contains stop/skip/retry ("next to the bus stop") is read back from run.heard and taken as words.
The question text ends in the OWNER_ANSWERS shape because findings/consume.ts isOwnerQuestion (R155) shows the mission blocked from that sentence.
The owner answering restarts the card time limit; waiting is not work.

## Tried and ruled out
runApprovals kind "step" for the card ask: it has the four buttons, but the card contract asks for askPaused and needs_info needs free text anyway.

## Watch out
NOT done here: run_lifecycle.ts openRun still asks its own Approve/Deny start approval for an Apprentice task without planned steps, so an Apprentice card is asked twice until openRun leaves a card task to runCard (skipped test in card_loop.test.ts).
NOT safe yet: on a minion the mode gate in aux-node/src/wire_trust_minion.ts answers allow for every pane act and pane/src/driver/actions.ts lets that allow replace the classifier approval, so Save/Send/Delete/Buy/Upload clicks in a card run without asking. Plain Save and Upload are also unclassified in pane/src/driver/safety.ts, and one approved Operator batch covers later deletes (pane/src/controller/act.ts batchOk). Skipped tests with the reasons are in runner/card_sensitive.test.ts. app_op change commands do ask.
No buttons read the progress payload field `ask` yet (the mirror is a later card).
