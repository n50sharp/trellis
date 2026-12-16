---
title: A new file imported by the Talk page needs both minion allowlists
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_2f5f01b7
cost: { minutes: 1, tokens: 2397 }
id: l-7b0e25b0
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/src/minionui/ui.ts
---

## Decided
voice-echo.mjs is listed in PAGES in aux/packages/aux-node/src/minion_pages.ts and in the static-name regex in aux/packages/mission/src/minionui/ui.ts, next to voice-player.mjs, because the minion serves static files from these two hand-kept lists and answers 404 for any other name.
## Watch out
voice.mjs imports its helpers at module load, so a helper missing from either list stops Talk on the minion page while the overlord page still works (before the fix, minion_pages.test.ts failed with 404 !== 200). Add a new helper to both lists and to minion_pages.test.ts and ui.test.ts, otherwise it breaks only on the minion path. The Ryzen echo harness was not rerun after this change, because the orchestrator said not to and no Talk logic changed.
