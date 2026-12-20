---
title: A text box quoted as label (value ...) counts as seen (k62r)
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_47bc8f0a
cost: { minutes: 11, tokens: 87889 }
id: l-d96ca2b7
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/card_evidence.test.ts
  - aux/packages/mission/src/runner/card_loop.ts
  - aux/packages/mission/src/learn/service.ts
---

Decided: in aux/packages/mission/src/runner/card_loop.ts quotedBox now takes a box quote with or without the role word and the [eN] ref: 'Choose a start (value "Marina Bay Sands")' is a box when a fresh read line is a textbox/searchbox/combobox of that name (case and spacing loose). A new boxHolding makes a bare quote count when a read box line itself carries (value "...") equal to it. A read line that carries a value must equal the quoted one (a box with another value is still 'not on the page'). Cause (VERIFIED by reading code and the 20261220T121428-cards run): quotedBox needed the role word at the start, so the agent's role-less quote was undefined and confirmedText searched only lines outside the boxes; k62m C (191149 replay) covered only the role-word form. Ruled out: changing learn/service.ts look to write box values (outside owns; it writes role and label only, so on the real read a box value can never be compared, only the name). Watch out: on the real read the quoted value is unverified (it stands only for a text shown nowhere else, as k62m C); a bare name with no value wrapper and no role word is still not a box quote; box values still never prove a number (k62j) and the k62m action-record check is untouched. accept.ts needed no change: it only reads the runner's verdict. NOT done: no live Ryzen rerun of the OSIRIS mission (install is a separate yes).
