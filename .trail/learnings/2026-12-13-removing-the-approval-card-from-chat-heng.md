---
title: "Removing the approval card from chat requests means changing the learn modules, not wire_learn"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_4dbecd1f
cost: { minutes: 1, tokens: 2592 }
id: l-eda17426
scope: repo
status: active
src: agent
---

Decided: the R210 rule (anything the owner types in a chat starts with no approval card) cannot be done from wire_learn.ts, explore_chat.ts and source_chat.ts alone. wire_learn.ts only builds the 'approvals' object and passes it on; the cards are raised in: learn_agent_watch.ts startWatchOnce (explore + Watch/Learn: approvals.request with exploreApprovalText / watchLearnApprovalText, task 'learn-rec:<pane>:<n>', an aborted wait -> E_DENIED 'stopped waiting for the owner's approval'); learn_ext_recording.ts (side-panel Watch); learn_tool_access.ts apiLearnApprove used by learn_api_capture.ts (Learn API) and askOwner tag 'learn-tool:' (running a learned skill that changes the app: ask the owner whether that is a chat request or the agent's own risky action); read code = wire_learn.ts sourceHost.approve -> aux-node/src/wire_source_chat.ts approve -> source_chat.ts deps.approve, with sourceApprovalText re-exported by mission/src/assist/index.ts.
Tried and ruled out: an auto-approving wrapper around 'approvals' inside wire_learn.ts. It forges an owner decision in aux, adds code instead of deleting it, and cannot tell an owner-typed request from an agent's own app_learn start. Removing only source_chat.ts's card or only explore_chat.ts's 'You did not approve exploring' line: each still needs wire_source_chat.ts / assist/index.ts, and half a removal leaves a card with no wording for a decline.
Watch out: these tests pin the cards and must change with them: aux-node wire_explore_hosts_r152, wire_source_chat, wire_ui_minion, fast_act, wire_learn; mission approvals_limit, browserext/http, runner/r205b_owner_words, static/learn.test.mjs, assist/explore_chat, assist/source_chat; tools app_op; browser-ext sidepanel tests. The cause of 'later asks got no reply' after a dropped card is not inside explore_chat.ts or startWatch: explore_chat.ts releases its tab hold in a finally and startWatch clears pendingStarts in a finally, so look at the assist chat's working state and the run approvals clean-up (limitRunApprovals) with the Ryzen logs named in CHANGELOG R210.
