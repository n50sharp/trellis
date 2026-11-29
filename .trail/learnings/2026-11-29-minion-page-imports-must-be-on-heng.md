---
title: Minion page imports must be on the minion server whitelist
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_a65314fd
cost: { minutes: 2, tokens: 52676 }
id: l-8eb998cc
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/static/card-size.mjs
---

Decided: minion-operate.mjs is served as /mission/static/operate.mjs by aux-node/src/minion_pages.ts, which only answers file names listed in its PAGES map (everything else 404s). Any new static import in minion-operate.mjs MUST be added to PAGES, or the whole module graph fails and the page's steps row, polling and R64 min/max buttons never run, while disk-based tests and the accept command stay green. Added card-size.mjs to PAGES and a guard test in minion-operate.test.mjs that parses minion-operate.mjs imports and checks each against PAGES. Ruled out: a second copy of the min/max code (card says reuse). Watch out: Agent Chat has no maximize button on either page (assist-panel.mjs has none); adding one needs card-size.mjs CARD_DEFS or a new helper, both outside this card's owns, so it was left for the orchestrator to decide.
