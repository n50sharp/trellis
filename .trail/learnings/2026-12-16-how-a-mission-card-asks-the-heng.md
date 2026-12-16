---
title: How a mission card asks the owner and waits
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_6a1e40a5
cost: { minutes: 1, tokens: 2985 }
id: l-b8c4684c
scope: repo
status: active
replaces: l-de161249
src: agent
touches:
  - "aux/packages/mission/src/runner/card_loop.ts#runCard"
  - aux/packages/mission/src/runner/card_sensitive.test.ts
---

## Decided
A mission card asks through runner/run_lifecycle.ts askPaused (Apprentice before the card; Apprentice and Operator on needs_info and on a gate still unmet after the rework). run.ts steer() hands askPaused only the words replyOf knows (Retry/Skip/Stop); 'Approve', 'change to ...', 'Accept' and a free-text answer go to MissionSession.talk. So runner/card_loop.ts askCard wraps session.talk for as long as its question waits, takes the words its Question.read accepts and passes the rest on as a talk turn. A longer message that only contains stop/skip/retry ('next to the bus stop') is read back from run.heard and taken as words.
The question text ends in the OWNER_ANSWERS shape because findings/consume.ts isOwnerQuestion (R155) shows the mission blocked from that sentence.
The owner answering restarts the card time limit, because waiting is not work.

## Tried and ruled out
runApprovals kind 'step' for the card ask: it has the four buttons, but the card contract asks for askPaused and needs_info needs free text anyway.

## Watch out
NOT safe yet: on a minion the mode gate in aux-node/src/wire_trust_minion.ts answers allow for every pane act and pane/src/driver/actions.ts lets that allow replace the classifier approval, so Save/Send/Delete/Buy/Upload clicks in a card run without asking. Plain Save and Upload are also unclassified in pane/src/driver/safety.ts, and one approved Operator batch covers later deletes (pane/src/controller/act.ts batchOk). Skipped tests with the reasons are in runner/card_sensitive.test.ts. app_op change commands do ask.
No buttons read the progress payload field ask yet (the mirror is a later card).
