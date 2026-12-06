---
title: "A mission step is checked by what it achieved, not exact planner numbers"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_e5d5d844
cost: { minutes: 8, tokens: 109742 }
id: l-70602044
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/plan/turn_d109a.test.ts
  - aux/packages/mission/src/runner/steps.ts
  - aux/packages/mission/src/runner/steps.test.ts
  - aux/packages/mission/src/learn/service.ts
---

## Decided
confirmDoneWhen (aux/packages/mission/src/runner/steps.ts) matches numbers with a tolerance: positions within 0.1, other numbers by size and first three digits. Names that all show override a differing number, and a matching lat/lon pair overrides a missing place name (a page may say Serangoon for Changi). ON/OFF, quoted phrases and ids stay exact. planningPrompt (plan/turn.ts) forbids made-up numbers. Why: the v1.0.8 gate paused on a step that was done, because invented 1.3500 and 103.9900 had to appear as text.
## Tried and ruled out
Letting names override any differing number: app names such as God's Eye View are always on the page, so a position more than 1 degree away still fails.
## Watch out
The page address only counts when it arrives as an 'address "<url>"' line. LearnService.look (mission/src/learn/service.ts) did not add one when this was written, although PaneView has url; until it does, the position check never sees the live address. A single quote only opens a quoted phrase at a word edge, else two apostrophes made a phrase no page could show. The 06 Dec M1 chat log was not available, so the test done_when is rebuilt from the card.
