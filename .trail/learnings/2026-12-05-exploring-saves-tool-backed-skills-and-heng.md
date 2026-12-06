---
title: "Exploring saves tool-backed skills and keeps the app's reads"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_5ee9ed7d
cost: { minutes: 1, tokens: 3925 }
id: l-18a5dbed
scope: repo
status: active
replaces: l-313eb92a
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/tool_way.ts
  - aux/packages/mission/src/learn/seed.ts
  - bench/explore-score/run-explore.mjs
---

Decided: the bench and the live session share two functions in aux-node/src/wire_learn.ts so the bench measures the product: wireExploreReach (objectives.tool / objectives.read) and keepExploredReads (the data calls seen while exploring are checked once in the page and saved as the app's driver skill, SKILL.md read_ops plus ops/*.json, through the change check). The bench stands in for the change check with keptReadProposer (bench/explore-score/explore-lib.mjs); each kept read operation counts as one via_read, and does not enter covers/working. Tool inputs (tool_way.ts guessValue; seed.ts hintFrom and parts): example, then an input's LISTED choice, then an earlier answer with the same field name, then a quoted instance in the app's words, then the type. The listed choice must come before remembered answers: find_infrastructure and get_map_features failed because another answer's 'kind' field overrode the enum (kind is a top-level input there, not nested), and why/retry kept the first error. withListedChoice also follows a dotted or indexed path from 'arguments.a.b must be one of' under the tool's own inputs only (never private or prototype names). A change tool is saved untested and never called. Ruled out: an origin refusal by the app's local-only tool endpoint (page-side calls with credentials omit were answered; the first 0 was the unwired bench plus unfilled inputs). Last measured 15 min run BEFORE the kept reads and the choice fix: covers=16 working=10 via_tool=9 via_read=0 via_screen=23; not re-measured here. Watch out: 'The tool failed; try again later' is that app's catch-all, so a fixed choice may still end there. Open lead, from a second session's direct call of the tool code and NOT verified through exploring: an area given as a place name failed while lat/lon/radius_km and bbox answered, so trying the object's number inputs after the text one fails may recover aircraft_in_area and other area tools. PRIVATE name checks treat only password-like words (not 'pass' in next_satellite_pass) as private.
