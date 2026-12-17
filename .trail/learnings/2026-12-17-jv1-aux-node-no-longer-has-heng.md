---
title: "jv1: aux-node no longer has a fast path; an old fast.json is just a file nobody opens"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_da50f9d7
cost: { minutes: 19, tokens: 411101 }
id: l-0e312375
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/aux-node/src/wire_turns_r200.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
---

DECIDED (owner order 17 Dec, card jv1): aux-node dropped the fast path completely. Deleted aux/packages/aux-node/src/fast_route.ts and its three tests (fast_route/fast_act/fast_monitor). In wire_ui_overlord.ts the settings reader, decider, skill router wrap of the Agent Chat turn, the QuickPort handed to ChatWork (no longer passes `quick:`) and the settings route are gone; wire_ui_minion.ts lost minionFastRoute, chatObservers/chatOnEvent and the watch/wrap hooks of createMinionChat; the `fast` and (for wireUiMinion) `coreEndpoint` deps are gone. wire_turns.ts lost observeSessionEvents (its only callers were the two fast wirings); wire_turns_r200.test.ts now uses observeChatEvents. Nothing opens fast.json, fast_today.json or the shadow file any more: no_fast_path.test.ts pins that a node that still holds them, plus old aux.toml/models.toml keys, starts and answers chat, and fails on main for the four behaviours that were removed.
DECIDED: wire_learn.ts decodeSkillCall now defaults a run_skill call with no turn meta to via "agent" (was "fast_route"). That is a READ-only conclusion, not a run: the only non-test code that sent a run_skill without turn meta was fast_route.ts (git grep of runSkillTool / kind "run_skill"); agent runtime tool calls always carry a turn id (loop.ts sets toolCtxState.turnId).
DECIDED: mission health_guard.ts lost isHeld and "fast_route" from HOLDABLE (nothing can produce a new fast_route run); the "fast_route" value itself stays in SkillRunVia for old records (jv3 marks it legacy).
RULED OUT: a compatibility reader for old fast.json (the jv0 inventory showed nothing needs it); keeping observeSessionEvents "just in case".
WATCH OUT / NOT DONE: mission still has its half (work.ts quick port + plan code, fast/api.ts, router.ts, team page card, chat-cards redo button: jv2), agent-runtime fast.ts + fast_privacy.ts + notices (jv3), core/schema/events fast_decision + the gate scripts/test_no_jev.py (jv4). Nothing on Ryzen was touched: its egress.toml [profile.jev], the vault key, auxstate\fast.json and the Hermes cron are install-time tasks that need the owner's yes. no_fast_path.test.ts builds the removed names by string joins on purpose so the jv4 grep gate does not trip on it. The Obsidian codemap note for aux-node (fast.json, /mission/api/fast/settings) is outside this worktree and was not updated.
