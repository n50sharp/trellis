---
title: T158 SOP skill parser and matcher
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_2646b8ee
id: l-6332f946
scope: repo
status: active
src: agent
touches:
  - aux/packages/skills/src/driver.ts
  - aux/packages/skills/src/sop.ts
---

Implemented parseSopSkill and sopMatch in aux/packages/skills/src/sop.ts, exported matchOrigin from driver.ts, added testdata/sop-example/SKILL.md and docs/sop-skill.md. Rejected unknown keys and empty optional arrays in sop_allow entries so typos cannot silently widen an SOP.
