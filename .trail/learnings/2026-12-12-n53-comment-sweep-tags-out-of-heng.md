---
title: "N53 comment sweep: tags out of comments, trailing comments left"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_b48845df
cost: { minutes: 13, tokens: 249243 }
id: l-08584860
scope: repo
status: active
src: agent
---

Decided: comment lines in agent-runtime, pane, browser-ext, tools, skills, memory, fleet, aux-sdk and canvas lost their card ids, version tags and dates (R-, D-, C-, T-, M-, K- numbers, t_ ids, 'v1.1.2 X:' prefixes, owner-dated quotes); the sentence that says why stays. Doc-path citations (docs/78-v110-design.md, research/..., spec/story ids E##-S##) stay because they point at a real file. Stale FOLLOW-UP notes were deleted: outcome.ts textSkillRuns (loop.ts now appends skill_run in the same ledgerAppend) and run_skill.ts runMetaOf (ToolContext now has model). loop.ts header is 6 lines, not 12. Ruled out: editing trailing comments after code (loop.ts, sidepanel.ts, projection.ts, update.ts still carry R125/D84-style tags): the card's proof command (git diff -U0 | grep -vE comment-start-lines) must print nothing, and a trailing comment is a code line to it. Watch out: a first-letter capital must not be put on an identifier that starts a comment (opts.sessionId, turn.btw, wall_s); a test title must not change (the MEMEVAL m8 title in memory/src/facts_time.test.ts holds '6 M8 cases'). Tests that read source text (kheira_names, sidepanel_approvals, terminal.test, static-page.test, ember.test) assert code, never a comment.
