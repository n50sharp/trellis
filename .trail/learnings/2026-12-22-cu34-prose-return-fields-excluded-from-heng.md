---
title: cu34 prose return fields excluded from G2
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a883bac3
id: l-9ef41c60
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/cards_prompt.ts
---

Decided: updated cardsPromptLines() (aux/packages/mission/src/plan/cards_prompt.ts:57) to tell the planner returns holds only values shown word for word on the page (no prose, summary, or report fields), and filtered PROSE_RETURN_FIELD (report, summary, source, note(s), explanation, message, prose, description) out of G2 in codeGates() (cards_prompt.ts:108-118) while keeping all returns fields in G1. Ruled out: changing card_loop.ts checkMatch, since G2 field scoping already prevents blocking on prose while keeping numeric route checks strict. Watch out: cards_prompt.test.ts:401 asserts the prompt does not contain 'words the page shows'. Verified red on 8ff5cdbe (4417 pass, 1 fail) and green on 5d55db4b (4418 pass, 0 fail, accept-ok) via Ryzen.
