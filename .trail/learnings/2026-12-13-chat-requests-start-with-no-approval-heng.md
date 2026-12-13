---
title: Chat requests start with no approval card; the clean-up treated the explore card as finished and left later asks waiting
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_4dbecd1f
cost: { minutes: 1, tokens: 1861 }
id: l-8ca17ce3
scope: repo
status: active
replaces: l-eda17426
src: agent
touches:
  - aux/packages/aux-node/src/learn_agent_watch.ts
  - aux/packages/aux-node/src/learn_tool_access.ts
  - aux/packages/aux-node/src/learn_api_capture.ts
  - aux/packages/aux-node/src/learn_ext_recording.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/assist/source_chat.ts
  - aux/packages/mission/src/assist/explore_chat.ts
---

## Decided
R210 (Cheng 12 Dec): explore, Watch/Learn (agent start and side panel Watch me), Learn API and 'use source code' start with no approval card, in every mode and on every chat path. The cards were deleted where they were raised, not wrapped: learn_agent_watch.ts startWatchOnce (card, wait, signal and waitMs params, the second mode check), learn_tool_access.ts apiLearnApprove/exploreApprovalText/watchLearnApprovalText/RAN_OUT_MESSAGE, learn_api_capture.ts (approve port answers yes at once, preapprovedApi gone), learn_ext_recording.ts (no card, no watch/api card join; status keeps approvals: [] because the add-on reads that field), source_chat.ts deps.approve/sourceApprovalText/SourceApprovalCard and wire_learn.ts SourceHost.approve. askTab lost its 750 ms grace split: the split only existed so the card could go up before an add-on tab answered; now the tab is asked in full (probeMs, 10 s) and a dead tab is refused plainly.
Kept on purpose: the learn-tool card (running a learned skill that CHANGES data; app_op also runs it in missions), the learn-host card (non-public host or a write while exploring), learn-delete-all, mission step approvals, Apprentice-only Watch/Learn and Learn API, one session per tab, time limits, Stop.

## Cause of 'later asks got no reply' (v1.1.2 Ryzen)
The explore card carried mission_id 'learn-rec' (no mission running), so missions.ts bindCleanup approvals() judged it ended and clearApproval -> chatApprovals.cancel -> runs.cancelTask resolved it as 'deny': 'You did not approve exploring'. The next ask raised a new card nothing showed, and the overlord path (wire_ui_overlord.ts exploreChat -> overlordExploreChat) passes no signal and the Kheira start had no waitMs, so the start and the chat waited until the next clean-up. With no card there is no wait. Gate: wire_learn.test.ts 'R210 gate' drives POST /mission/api/assist through wireUiOverlord over the real learn wiring, two asks in every mode, with a stand-in that drops the first card the way the clean-up did.

## Tried and ruled out
An auto-approving wrapper around 'approvals' in wire_learn.ts (forges an owner decision, adds code). Putting the end-to-end gate in the mission package: mission cannot import aux-node (no dependency, package.json is off limits) and the card lived in aux-node, so a mission-only test could not catch this regression; the gate runs in aux-node's normal test run instead.

## Watch out
mission/src/learn/apilearn.ts still calls ports.approve and has the late-probe/withdraw code; with aux-node's port answering yes at once it is dead but it is outside this card's files. wire_source_chat.ts run() still accepts an unused agent because wire_ui_minion.ts passes it. tools/src/app_learn.ts description still says start 'asks the owner to approve once' (outside this card). pane/src/controller/act.ts setModeGate turns every decision into allow during an owner chat turn (OWNER_CHAT_RULE), so on a pane WITH a mission mode gate a payment click in a chat turn does not ask; with no gate actions.ts needsApproval asks. That is not what Cheng's 'go with 1' says; it needs its own card.
Twelve aux-node test files outside this card still wait for or approve the removed explore/watch/Learn API card and fail (28 tests on Ryzen at a260e778): wire_learn_sweep, wire_learn_skilltest, wire_learn_skilltest_ext, wire_learn_readops, wire_learn_unstick_x2, wire_learn_recheck_x4, wire_services, wire_learn_explore_tools, wire_learn_keep_reads, wire_learn_seed_tool, wire_learn_trylog_x5, wire_learn_rx_review_t8abcdbbb. Their fix is to drop the approve step (as done in wire_learn.test.ts); 'R110b: the approval card says 15 minutes' and the x2 'timed out waiting for the approval card' tests pin the removed card and go. Do not trim side panel or browserext/http.test.ts card tests for this: they test the side panel and the http route with fakes, code that still exists.
