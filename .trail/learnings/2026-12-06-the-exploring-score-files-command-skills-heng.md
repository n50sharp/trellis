---
title: The exploring score files command skills by their whole text and tests them with one call
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_80e16e64
cost: { minutes: 35, tokens: 231115 }
id: l-906755ea
scope: repo
status: active
src: agent
touches:
  - bench/explore-score/command-skill.mjs
  - bench/explore-score/README.md
  - bench/explore-score/score-lib.mjs
  - bench/explore-score/run-explore.mjs
  - bench/explore-score/explore-lib.mjs
---

## Decided
- bench/explore-score/command-skill.mjs: a skill with an app command behind it is ranked by BM25 plus the old phrase score (rankCommandSkill) over each ability's name and words; the ability must share a word with the skill or command NAME. It covers one ability only. answer-key.json stays frozen (a test pins its sha256). Click skills are scored as before.
- A skill whose first way is the command or a kept read is called once (callCommandOnce: toolClient + runToolWay from mission/src/learn/tool_way.ts, objectives.read from wireExploreReach); never a change step. Working = doneMet(answer, ability): only done texts an answer can show (data returned, From and To, a list, a distance, a brief). Screen done texts (layer on, card shows Following, address changes) are never met by a read, so Get recent launches and Get traffic flow are covered, not working. This is a strict reading of the card; the owner has not confirmed it.
- BM25 is ported from Hermes tools/tool_search_catalog.py (_bm25_score, _corpus_stats, the intent-word gate of _gate_token).
## Tried and ruled out
- Phrase matching on the whole text alone: 'Get aircraft track' matches no C11 phrase ('recent path'), so it landed on follow.
- Reusing the done-check of the saved skill (evaluateCheck data case): it compares the field names learned while exploring, not the ability's done text.
- pi packages have no ranking to reuse.
## Watch out
- results/*.json keep placements only, so the f0e32a87c7 test adds the commands' words in test/fixtures/f0e32a87c7-commands.json.
- objectives.read matches ops on any shared word of three letters, so a read skill can be answered by an unrelated op.
- Real score not run after this change; only a smoke run against a local fake app. A bench run in a fresh worktree needs pnpm install in aux/ first.
