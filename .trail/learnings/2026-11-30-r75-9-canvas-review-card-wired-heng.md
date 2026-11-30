---
title: R75-9 canvas review card wired to LearnOpsService and read_ops
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_cfb7eacf
id: l-a2c3dd58
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/learn.test.ts
  - aux/packages/mission/src/learn/skillfile.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/learn.test.mjs
---

Fixed two rework findings: (1) aux/packages/mission/static/learn.mjs now calls GET /mission/api/assist/learn-reviews and POST /mission/api/assist/learn-review (LearnReviews / LearnOpsService) for Keep/Drop/Rename/Save instead of a non-existent /learn/api/save route; (2) aux/packages/mission/src/learn/types.ts (LearnedSkillInfo.read_ops) and skillfile.ts (parseSkillText extractReadOps) expose read_ops from SKILL.md frontmatter on GET /mission/api/learn/skills, and collectOps in learn.mjs reads both string/object read_ops and saved LearnReview ops.
