---
title: "Mission test merge t5a: 40 split files into 15 module files"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_e8c77560
cost: { minutes: 1, tokens: 44345 }
id: l-50bc0bc5
scope: repo
status: active
src: agent
---

Decided: merged the card-named split tests (assist_*_r200, objective_d108*, explore_chat_* 13 files, runner r158/r197/steps, trust/modes_r73, web/static-page into web/ui_pages) into one keep file per module, every test() title verbatim so CHANGELOG card-id greps still hit. Proof is the sorted spec title list before/after on Ryzen (empty diff, same pass count), not a line count: 9373 -> 8710 lines in the touched files (-663). Ruled out: rewriting or de-duplicating test bodies (a title list diff would then hide real coverage loss); a shared rig file (each keep file keeps one copy of its own boot helper). Watch out: tests run on Ryzen only via ryzen-test.sh; node --test uses src/**/*.test.ts so a new helper file must not end in .test.ts. Learning-keep files: assist.test.ts, objective.test.ts, explore_chat.test.ts, r197_modes.test.ts, r158_plan_journal.test.ts, steps.test.ts, modes.test.ts, ui_pages.test.ts.

Group 19 note: learn/http_share.test.ts also gained the 2 tests from aux-node/src/wire_ui_skills_share.test.ts (mission half). Those 2 titles appear only after; the aux-node original is dropped by the aux half, outside this card. Ryzen mission suite: 3187 pass before, 3189 after, 0 fail; the sorted title diff is exactly those 2 lines.
