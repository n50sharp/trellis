---
title: "A mission step is checked by what it achieved; the page address is a look() line (D109a, corrected)"
author: Heng
date: 2026-12-06
branch: main
id: l-d8405d77
scope: repo
status: active
replaces: l-70602044
src: agent
touches:
  - "aux/packages/mission/src/runner/steps.ts#confirmDoneWhen"
  - aux/packages/mission/src/plan/turn.ts
  - "aux/packages/mission/src/learn/service.ts#look"
  - aux/packages/mission/src/runner/steps_d109a.test.ts
  - aux/packages/mission/src/learn/look_address_d109a.test.ts
---

Decided: confirmDoneWhen (runner/steps.ts) matches numbers with a tolerance: positions within 0.1, other numbers by size and first three digits. Names that all show override a differing number, and a matching lat/lon pair overrides a missing place name (a page may say Serangoon for Changi). ON/OFF, quoted phrases and ids stay exact. planningPrompt (plan/turn.ts) forbids made-up numbers in done_when. LearnService.look (learn/service.ts) now emits 'address "<url>"' right after the page title (look_address_d109a.test.ts), so the live map position in the URL hash is seen by the check. Ruled out: letting names override any differing number (app names are always on the page). Watch out: a single quote only opens a quoted phrase at a word edge, else two apostrophes made a phrase no page could show; add-on (attached) tabs must fill PaneView.url for the address line to appear. Corrects the earlier learning, whose watch-out said the address line was missing.
