---
title: "aux-node comment sweep: ids out, why stays, trailing comments left"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_ee262180
cost: { minutes: 11, tokens: 181537 }
id: l-b63f3eda
scope: repo
status: active
src: agent
---

Decided: removed card ids, version tags and change-history labels (R123, D108i, C18, T046, t_xxxxxxxx, 'v1.1.2 X2:', 'Review t99', 'Ryzen v1.0.16:') from full-line // and /* */ comments across aux/packages/aux-node/src product files (991 lines rewritten, none deleted, wc -l unchanged at 28020). The sentence that says why the code is shaped that way stays; design-doc pointers (docs/78-v110-design.md 6.2, docs/spec PRD story ids E16-S18, spec 011-015) were kept because they point at a design, not at a card. Ruled out: editing trailing comments after code (88 lines such as 'foo(); // D86 ...' in missions.ts, minion_pages.ts, wire_services.ts, wire_learn.ts, wire_ui_minion.ts) because the card's proof (git diff -U0 | grep ... prints nothing) counts any changed code line, so they need a later card that accepts a code-line diff. Ruled out: touching text inside multi-line template strings (64 lines in aux-node product files) - checked with a small state scanner that every changed line sat in a block comment or started a // comment in code state. Watch out: tests read wire_turns.ts, panes.ts, tailnet.ts, wire_services.ts, main.ts, wire_ui_overlord.ts, wire_ui_minion.ts source text (kheira_names.test.ts, missions_watch_pictures.test.ts, panes.test.ts, wire_trust_minion.test.ts, fast_act.test.ts) but assert code patterns (e.g. no 'restart Trellis', no 'daily_cap_usd: 0.5' literal), never a comment, so do not put those words into a comment.
