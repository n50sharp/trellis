---
title: "Exploring tool-backed skills: inputs from the app's words and earlier answers"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_5ee9ed7d
cost: { minutes: 22, tokens: 26389 }
id: l-76a14456
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/seed.ts
  - aux/packages/mission/src/learn/tool_args.test.ts
  - aux/packages/mission/src/learn/tool_way.ts
  - bench/explore-score/results/2026-12-05-199017f7ed.json
  - bench/explore-score/results/2026-12-05-bd60db533d.json
  - bench/explore-score/run-explore.mjs
  - aux/packages/aux-node/src/wire_learn_explore_tools.test.ts
  - aux/packages/mission/src/learn/index.ts
  - bench/explore-score/explore-lib.mjs
---

Decided: the bench and the live explore sweep share one function, wireExploreReach (aux-node/src/wire_learn.ts), that sets objectives.tool and objectives.read, so the bench measures what the product does. Every READ tool of the seed list is tried once up front (prime), the ones needing no value first; each answer is remembered by field name (tool_way.ts rememberValues) so an id from one tool fills the same-named input of the next (get_aircraft_info after aircraft_in_area). Inputs come from, in order: example, remembered answers, listed choice, a quoted instance in the app's own description (seed.ts hintFrom: 'such as "Taiwan"'), then the type (boolean false, number mid-range). An object input is built from its required parts or its first text part. When the app complains about inputs (inputComplaint: 'Give exactly one of', 'must be one of') tryTool adds the listed choice or one optional input at a time (max 3 more calls); a change tool is saved untested and never called. Measured on Ryzen with the page-side client (cdpToolFetch, credentials omit): the app's local-only tool endpoint (loopback, Host on its port, Origin equal to Host) DID answer same-origin page calls, so the earlier 0 tool skills were the unwired bench plus guessable inputs, not an origin refusal. 4 min run: 3 via tool; 15 min run before the fixes: 9 via tool, 0 via read. Ruled out: a node-side fetch (no Origin, works but panes use the page); retrying every failed tool each round (8 calls per down tool). Watch out: PRIVATE name checks matched the word pass inside next_satellite_pass and refused the tool; now only password/passwd/passcode/passphrase or a bare pass. Tools that answer 'The tool failed; try again later' (feeds with keys the packed app copy lacks, since .env is excluded) are not retried and not saved. via_read stayed 0: objectives.read only runs after a tool attempt fails for an item with tool/api evidence; reads kept at the end of a session (LearnOpsService) are not wired in the bench (needs the change check).
