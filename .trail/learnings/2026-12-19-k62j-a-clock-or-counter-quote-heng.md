---
title: "k62j: a clock or counter quote is neither proof nor failure; text-box values never reach the card check"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_a3d66e9d
cost: { minutes: 18, tokens: 110049 }
id: l-4bdc2485
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/card_evidence.test.ts
  - aux/packages/mission/src/runner/card_loop.ts
---

Decided: in card_loop.ts checkMatch a quoted line with a time of day (TIME_OF_DAY: HH:MM:SS, or HH:MM with Z/UTC/GMT/AM/PM) is dropped from the quotes even when it is still on the page, so it never proves a value (a quoted ZULU 01:15:38Z used to prove route_minutes=15 and the card was accepted) and never fails the gate. A quoted line with a number that is not on the page gets ONE second page read (checkGates, needsSecondRead); if a line of the same shape (digits masked) is only in one read and another only in the other, it is a counter that moved and is dropped too (changesByItself). If every quote is dropped the gate is unsure, not no. Plain default, no list of site names. Ruled out: reading the page twice on every card (the happy path stays ONE look; tests assert it); a bare HH:MM rule (it would eat a route duration like 1:05 h). NOT done: counting text-box values as page text for the card's own inputs (Cheng 19 Dec). The cause is outside this card's files: learn/service.ts look() writes a text box as role plus label only (service.ts ~L765 lines.push of role and name; RenderedRef in pane/src/driver/snapshot.ts has no value field), so the typed value 'Marina Bay Sands' is never in the lines card_loop.ts gets; checkMatch dropping textbox lines is not the cause on its own. Watch out: the unsure for an input only in a box (checkMatch unseen, test OSIRIS shows the start only in its box) is unchanged until look() emits the value. Also not covered: a counter line that IS on the page and quoted is still taken as proof (no second read on the happy path).
