---
title: "cz0: task-level card, done check by evidence not page words"
author: Heng
date: 2026-12-17
branch: main
cost: { minutes: 40 }
id: l-736746b9
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/card_loop.ts
  - aux/packages/mission/src/card/render.ts
  - aux/packages/mission/src/plan/cards_prompt.ts
  - aux/packages/mission/src/card/validate.ts
---

decided: a task-level card keeps card_version 1 and the planner stops writing gates; parseCardsReply (plan/cards_prompt.ts:174-190) fills G1 answer + G2 page_matches_answer in code, because validateCard demands 1-4 gates (card/validate.ts:226-230) and an invalid card is not an error: cardFor (runner/card_loop.ts:44-49) returns undefined and runner/run.ts:627-634 runs the task as steps, so a card without gates would silently lose its check on an older build.
ruled out: putting the done check in card/accept.ts - the page-word gate is checkPage in runner/card_loop.ts:95-105; accept.ts:65-71 only trusts by:runner verdicts. Also ruled out 'fields present' alone as done: a regex check on min/km (card_compare_ryzen.py:37-38) counted runs where the agent said it failed and quoted the previous route's numbers.
watch out: valueShown (runner/card_loop.ts:146-149) matches a number anywhere on the page and nothing ties the values to the inputs, so a page still showing the previous route passes; tie values to the agent's quoted evidence lines and the input names. The tab rule reaches the agent twice (card/render.ts:22 and runner/turn_text.ts:209) and the reload rule twice (turn_text.ts:218 plus a planner constraint).
