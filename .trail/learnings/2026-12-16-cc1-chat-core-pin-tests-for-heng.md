---
title: CC1 chat core pin tests for createMinionChat and createAssist
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_14fd5eef
id: l-b5441bd1
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_control.ts
---

Decided: pinned createMinionChat in aux/packages/aux-node/src/chat_core_pin.test.ts (PIN-MINION) and createAssist on operate/browser in aux/packages/mission/src/assist/chat_core_pin.test.ts (PIN-OVERLORD), with no product code edits. Ruled out: putting overlord wiring tests inside mission/src/assist (createAssist alone has no steps() and does not turn native tool_execution_start/end events into step lines; wire_ui_overlord.ts observeChatEvents + createStepFeed owns that). Watch out: on operate/browser, createAssist.plainWordsReply accepts plain prose without '{' in one turn, so retryPrompt only fires on broken JSON or non-letter replies; reportLines lives in aux/packages/aux-node/src/agent_control.ts while createMinionChat lives in wire_ui_minion.ts. Not done yet (later cc2-cc7 cards): moving createMinionChat's turn into mission/src/chat/chat_turn.ts and switching the Overlord chat onto it.
