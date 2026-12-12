---
title: "N51 comment sweep of mission/static: tags out, why stays"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_84d55c1e
cost: { minutes: 1, tokens: 1876 }
id: l-739f1288
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/talk-to.mjs
  - aux/packages/mission/static/minion-operate.css
---

Decided: stripped card ids (R123, D108i, T046, t_xxxxxxxx), version tags (v1.1.2, Kheira v1.0.7), story ids (E36-S04) and change history from comments in 74 non-test files of aux/packages/mission/static (.mjs, .css, .html), e.g. aux/packages/mission/static/operate.mjs, aux/packages/mission/static/assist-panel.mjs, aux/packages/mission/static/talk-to.mjs, aux/packages/mission/static/minion-operate.css. The sentence that says why the code is shaped this way stays; tag-only comments were deleted; spec pointers (spec 015, docs/ux/v112/r198-spec.md) stay because they point at design docs, not history. Done with a tag-prefix/parenthetical stripping script, then leftover mid-sentence tags (talk-to.mjs createTalkTo, operate.mjs, minion-operate.mjs, memory.mjs, ops.mjs) were reworded by hand. Ruled out: touching *.test.mjs files and titles; deleting narrating comments wholesale (most carry a why). Proof the code is unchanged: old vs new with comments stripped gives no code difference; 25 lines are code with a trailing comment, so the literal grep for non-comment lines prints those, but their code part is identical. Watch out: a test that reads these files as text and asserts a comment would now fail; mission static tests run on Ryzen only (ryzen-test.sh).
