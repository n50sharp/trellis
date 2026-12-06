---
title: "Exploring's tool skills are only scored right when test runs get the tool client too"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_5ee9ed7d
cost: { minutes: 86, tokens: 208950 }
id: l-64c1e8db
scope: repo
status: active
replaces: l-18a5dbed
src: agent
touches:
  - aux/packages/mission/src/learn/objective.test.ts
  - aux/packages/mission/src/learn/objective.ts
  - bench/explore-score/run-explore.mjs
  - aux/packages/mission/src/learn/tool_args.test.ts
  - aux/packages/mission/src/learn/tool_way.ts
  - bench/explore-score/README.md
  - bench/explore-score/explore-lib.mjs
  - bench/explore-score/run-on-ryzen.sh
  - bench/explore-score/test/explore-lib.test.mjs
---

Decided: bench/explore-score gives its LearnService the app tool client with setTools (explore-lib.mjs wireBenchTools, no approve), the same client wireExploreReach (aux-node/src/wire_learn.ts) uses; without it replay.ts failed every tool skill that has no click steps, so all earlier results showed tool skills as not working. The bench also shares keepExploredReads with the live session. Skill counts (via_tool, via_read, via_screen) are separate from operation counts (read_ops); the kept reads are ONE driver skill. In aux/packages/mission/src/learn/tool_way.ts tryTool: when the tool itself reports an error and an object input was sent by its text part, it is sent once more by its number parts (withNumberForms): an area given as a place name failed with the app's catch-all 'try again later' while lat/lon/radius answered; this took tool skills from 7 to 18. Not done for transport failures or change tools. In objective.ts firstRecord, a list of plain words (feeds that did not answer) no longer hides the answer's records. Inputs: example, listed choice, earlier answer, quoted instance, type (listed choice must come first). Measured 6 Dec, 15 min: covers=22 working=19 via_tool=18 via_read=2 via_screen=23 read_ops=12. Ruled out: an origin refusal by the app's local-only tool endpoint (page calls with credentials omit are answered). Watch out: two live-feed tool skills (aircraft in an area, military awareness) failed their test run only with 'did not answer within 6 seconds' (toolClient default timeoutMs) after answering while exploring; a longer run timeout was not tried. The scorer files 'Find aircraft' and 'Get aircraft info' under the live-flights ability because its answer-key words for follow/details do not match them; the key was left as it is. A run whose browser connection closes now fails plainly instead of printing a score.
