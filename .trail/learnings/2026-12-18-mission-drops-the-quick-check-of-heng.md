---
title: mission drops the quick check of watch jobs and the team page fast card
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_73084d6c
cost: { minutes: 27, tokens: 160561 }
id: l-6a5015be
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/chat/work_fast.test.ts
  - aux/packages/mission/static/team.test.mjs
  - aux/packages/mission/static/team.css
  - aux/packages/mission/src/chat/work.ts
  - aux/packages/mission/static/team.mjs
  - aux/packages/mission/static/team.html
  - aux/packages/mission/src/chat/work.test.ts
  - aux/packages/mission/static/test-kit.mjs
  - aux/packages/mission/src/learn/health_guard.test.ts
---

Decided (v1.3.2 jv2, owner order to remove JEV): mission/src/fast/ (api, router, checkplan + tests + testdata) is deleted. With checkplan gone the whole quick check of a watch job goes, not only the 'jev' rule kind: aux/packages/mission/src/chat/work.ts ChatWork has no QuickPort, no plan turn in add(), no #learn/#quickCheck; every tick is an agent turn (checkPrompt). Nothing outside mission passed deps.quick after jv1 (wire_ui_overlord.ts builds ChatWork without it), so threshold plans were already dead code.
Old saved jobs: chat-work.json written by an older Kheira can carry plan/plan_tried/plan_fails/plan_streak (rule kind 'jev' or 'threshold', or junk). work.ts dropLegacyPlan (called in load()) deletes those fields and sets plan_note = 'the quick check is not available any more, so the agent checks it'; status() appends plan_note. Pinned in src/chat/work_fast.test.ts (an old-style quick port in deps must never be called).
Kept on purpose: ChatWork.settled() now just awaits the save chain, because src/state_save.test.ts (not this card's file) calls it. chat/chat_turn.ts ChatTurnPorts.wrap is no longer wired by any caller (only chat_turn.test.ts uses it); removing it needs that test file, which jv2 did not own.
Team page: static/team.html #fast-section, team.mjs renderFastCard/loadFastSettings/saveFastSettings/fastAgreementGate/formatCostUsd, team.css .fast-* and .more-details/.more-count (only the fast card used them on this page) are gone; the 3 R76 tests in static/team.test.mjs went with them.
Not done here (outside owns): learn/skill_run.ts still labels via fast_route; static/chat-cards.mjs keeps the dead redo stub for '⚡ fast path' replies (and assist-panel.test.mjs, chat_cards tests); voice/notices.test.ts hermes-jev section is jv3. Watch out for jv4's no-JEV gate: work_fast.test.ts must name the legacy rule kind 'jev' to test it, so it needs an allowlist line.
