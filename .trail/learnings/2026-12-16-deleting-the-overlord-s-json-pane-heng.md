---
title: "Deleting the Overlord's JSON pane loop needs its 12 scripting test files in the same card"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_8f9c8621
cost: { minutes: 11, tokens: 190298 }
id: l-aea15778
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/partial_json.ts
  - aux/packages/mission/src/assist/prompts.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/assist/partial_json.test.ts
  - aux/packages/mission/src/assist/prompts.test.ts
  - aux/packages/mission/src/assist/chat_core_pin.test.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
---

## Decided
- assist.ts answer() has no JSON step loop now: operate/browser return pageTurn() (one native turn), mission/team do one JSON form turn plus the one retryPrompt retry. A JSON pane_act or take_work in a helper reply does nothing; parseReply keeps only say and patch.
- Gone: handOff, MAX_HANDOFFS, MAX_PANE_STEPS, validatePaneOp, AssistAnswer.acted, followUpPrompt, handoffPrompt, the pane part of retryPrompt, readPartialReply's acts flag.
- The hand-off rules (mission open, one task per machine, busy run, steps become a plan card) stay in the take_work host in aux-node wire_ui_overlord.ts. The JSON take_work of a machine agent (workPreamble) and of the Mission agent (parseMissionAgentReply) stays: answerTo still calls both.
- agent_profiles.ts needed no change: cc6 already took the JSON shape out of HANDOFF_HELP. JSON_PANE_SENTENCE stays, it upgrades installed personas.
## Tried and ruled out
- Landing this with only the card's owned files: on Ryzen at db0db503, 26 tests in 12 files outside owns fail because they script JSON pane_act / take_work replies. mission: assist_stream_r200, chat_core_pin, explore_source_routes, ext_update_chat, handoff_v0111, r194_no_cross_talk, r194b_leftovers, plan/r12_one_run. aux-node: agent_chat_approvals, fast_monitor, pane_route, wire_ui_overlord. A card that deletes a scripted reply shape has to own every test that scripts it.
## Watch out
- The code refusal of a pane click on another machine's pane from a mission's chat was in the deleted loop. On the native path the limit is prompt-only (tabRule in assist.ts); r194_no_cross_talk.test.ts:234 was the test of the code refusal.
- deps.paneAct is still wired and used, for snapshot reads before the turn.
- NOT done: rewriting or deleting those 26 tests (the branch is red until then), the comment at wire_ui_overlord.ts:846 that still names handOff, and removing checkedLine from evidence.ts and assist/index.ts (no product caller left).
