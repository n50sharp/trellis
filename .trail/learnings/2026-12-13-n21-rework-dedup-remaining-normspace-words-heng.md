---
title: "N21 rework: dedup remaining normSpace, words, clip, strList, asRecord copies"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_cf15b465
id: l-ca8e4c8c
scope: repo
status: active
src: agent
---

Decided: replaced exact normSpace copies in learn/checkup.ts, learn/skill_run.ts, learn/appwide.ts, learn/explore.ts; replaced wordsIn in runner/known_places.ts with words; replaced clip in runner/cap_text.ts and runner/progress.ts; replaced strList in plan/parse.ts and plan/skills_remote.ts; replaced asRecord in plan/resume.ts. Ruled out: runner/step_check.ts words filters w.length >= 3 (not > 0), so it stays.
