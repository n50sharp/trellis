---
title: "k62j: a clock or counter quote is neither proof nor failure; text-box values never reach the card check"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_a3d66e9d
cost: { minutes: 9, tokens: 19769 }
id: l-47e6fd49
scope: repo
status: active
replaces: l-4bdc2485
src: agent
touches:
  - aux/packages/mission/src/runner/card_loop.ts
---

Decided: in card_loop.ts checkMatch a quoted line with a time of day (TIME_OF_DAY: HH:MM:SS, or HH:MM with Z/UTC/GMT/AM/PM) is dropped from the quotes even when it is still on the page, so it never proves a value (a quoted ZULU 01:15:38Z used to prove route_minutes=15 and the card was accepted) and never fails the gate. A quoted line with a number that is not on the page is also dropped when it is a counter that moved: changesByItself compares this read with run.lastSeen, the page the runner read at its earlier check, and the line is a counter when a line of the same shape (digits masked) is only in one read and another only in the other. No extra look is taken (checkGates keeps one look per check; card_loop.test.ts counts looks by number and broke when a second look was tried). So a counter quoted on a card's FIRST check, with no earlier read, still fails once and is dropped at the rework's check. If every quote is dropped the gate is unsure, not no. Default is a time of day or a moved number, no list of site names. Ruled out: a second read inside one check; a bare HH:MM rule (it would eat a route duration like 1:05 h). NOT done: counting text-box values as page text for the card's own inputs (Cheng 19 Dec). The cause is outside this card's files: learn/service.ts look() writes a text box as role plus label only (the lines.push of role and name; RenderedRef in pane/src/driver/snapshot.ts has no value field), so the typed value 'Marina Bay Sands' never reaches card_loop.ts; checkMatch dropping textbox lines is not the cause on its own. Watch out: the unsure for an input only in a box (checkMatch unseen; test OSIRIS shows the start only in its box) is unchanged until look() emits the value. Also not covered: a counter line that IS on the page and quoted is still taken as proof; a moved line of the same shape can hide a stale page when it is the only quote (it ends unsure, never yes).
