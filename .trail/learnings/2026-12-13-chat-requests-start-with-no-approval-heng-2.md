---
title: Chat requests start with no approval card; the clean-up treated the explore card as finished and left later asks waiting
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_4dbecd1f
cost: { minutes: 1, tokens: 2604 }
id: l-31423aed
scope: repo
status: active
replaces: l-8ca17ce3
src: agent
---

## Decided
R210 (Cheng 12 Dec): explore, Watch/Learn (agent start and side panel Watch me), Learn API and 'use source code' start with no approval card, in every mode and on every chat path (Overlord chat, mission chat, minion chat). The cards were deleted where they were raised, not wrapped: learn_agent_watch.ts startWatchOnce (card, wait, signal and waitMs params, the second mode check), learn_tool_access.ts apiLearnApprove/exploreApprovalText/watchLearnApprovalText/RAN_OUT_MESSAGE, learn_api_capture.ts (approve port answers yes at once, preapprovedApi gone), learn_ext_recording.ts (no card, no watch/api card join; status keeps approvals: [] because the add-on reads that field), source_chat.ts deps.approve/sourceApprovalText/SourceApprovalCard and wire_learn.ts SourceHost.approve. askTab lost its 750 ms grace split: it only existed so the card could go up before an add-on tab answered; now the tab is asked in full (probeMs, 10 s) and a dead tab is refused plainly.
Kept on purpose: the learn-tool card (running a learned skill that CHANGES data; app_op also runs it in missions), the learn-host card (non-public host or a write while exploring), learn-delete-all, mission step approvals (pinned: r205b_owner_words.test.ts 'R210: a mission step in Apprentice mode still waits'), the risky-click classification (pinned: wire_learn.test.ts 'R210: a payment, delete or final-submit click'), Apprentice-only Watch/Learn and Learn API, one session per tab, time limits, Stop.

## Cause of 'later asks got no reply' (v1.1.2 Ryzen)
The explore card carried mission_id 'learn-rec' (no mission running), so missions.ts bindCleanup approvals() judged it ended and clearApproval -> chatApprovals.cancel -> runs.cancelTask resolved it as 'deny': 'You did not approve exploring'. The next ask raised a new card nothing showed, and the overlord path (wire_ui_overlord.ts exploreChat -> overlordExploreChat) passes no signal and the Kheira start had no waitMs, so the start and the chat waited until the next clean-up. With no card there is no wait. Gate: wire_learn.test.ts 'R210 gate' drives POST /mission/api/assist through wireUiOverlord over the real learn wiring, two asks in every mode, with a stand-in that drops the first card the way the clean-up did. It runs in aux-node's normal test run (part of the accept/merge check).

## Tried and ruled out
An auto-approving wrapper around 'approvals' in wire_learn.ts (forges an owner decision, adds code). Putting the end-to-end gate in the mission package: mission cannot import aux-node (no dependency, package.json is off limits) and the card lived in aux-node, so a mission-only test could not catch this regression.

## Watch out
The aux-node wire_learn_* and wire_services tests now start explore / Watch/Learn / Learn API without an approve step and, where they own a run approvals, assert no card. Only 'R110b: the approval card says 15 minutes' was deleted (it tested the removed card); the x2 stop-after-a-late-start tests stay, only their wait for the card went. Side panel tests (sidepanel_api_flow, sidepanel_approvals, test/sidepanel) and mission browserext/http.test.ts keep their card cases: they test the side panel and the http route with fakes, code that still exists.
NOT done here (outside this card's files): mission/src/learn/apilearn.ts still calls ports.approve and keeps the late-probe/withdraw code (dead now that aux-node's port answers yes at once); wire_source_chat.ts run() still accepts an unused agent because wire_ui_minion.ts passes it; tools/src/app_learn.ts description still says start 'asks the owner to approve once'; pane/src/controller/act.ts setModeGate turns every decision into allow during an owner chat turn (OWNER_CHAT_RULE), so on a pane WITH a mission mode gate a payment click in a chat turn does not ask (with no gate actions.ts needsApproval asks). That last one is not what Cheng's 'go with 1' says and needs its own card.
