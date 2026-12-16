---
title: The Overlord chat acts only through agent tools now; its JSON pane loop and JSON hand-off are gone
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_8f9c8621
cost: { minutes: 14, tokens: 239351 }
id: l-01f6b96c
scope: repo
status: active
replaces: l-aea15778
src: agent
touches:
  - aux/packages/aux-node/src/agent_chat_approvals.test.ts
  - aux/packages/aux-node/src/fast_monitor.test.ts
  - aux/packages/aux-node/src/pane_route.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.test.ts
  - aux/packages/mission/src/assist/assist_stream_r200.test.ts
  - aux/packages/mission/src/assist/chat_core_pin.test.ts
  - aux/packages/mission/src/assist/explore_source_routes.test.ts
  - aux/packages/mission/src/assist/ext_update_chat.test.ts
  - aux/packages/mission/src/assist/handoff_v0111.test.ts
  - aux/packages/mission/src/assist/r194_no_cross_talk.test.ts
---

## Decided
- On operate and browser a reply that still carries JSON pane_act or take_work is only its say (assist.ts pageTurn). deps.paneAct is used for one thing: the snapshot read before the turn.
- The hand-off rules (open mission, one task per machine, busy run, a mission's steps become a plan card) live only in the take_work host, aux-node wire_ui_overlord.ts fleetWorkBusHandlers, and their tests (D12, D38, D39, D48) live in wire_ui_overlord.test.ts on toolRig.
- The JSON take_work of a machine agent (workPreamble) and of the Mission agent (parseMissionAgentReply) stays. fast_monitor.test.ts takes its watch job through to: "mission" for that reason.
## Tried and ruled out
- No tool-level guard for a mission chat clicking a pane on another machine: wire_ui_overlord.ts sees no native pane call before it runs. The test is skipped as 'TODO cc7-follow-up: ...' in r194_no_cross_talk.test.ts.
- The two tests of approving a click on a minion's pane through the Overlord chat are deleted, not moved: native pane tools act on this node's panes only.
## Watch out
- NOT done, each needs its own card: the cross-machine click guard above; the take_work tool has no watch parameter, so a plain Overlord chat turn cannot start a watch job; createHelperAsks (mission assist/api.ts) now wraps only snapshot reads, so an approval raised by the agent's own click in a mission chat is not tied to that chat; checkedLine in assist/evidence.ts has no product caller left; the pane-op click carrier and its approval relay in wire_ui_overlord.ts have no chat caller left.
