---
title: T147 fleet skill adopter pull path
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_84c5c70d
id: l-a389e63d
scope: repo
status: active
src: agent
touches:
  - aux/packages/skills/src/adopt.ts
---

Implemented createSkillAdopter in aux/packages/skills/src/adopt.ts to adopt approved skill items from fleet memory. Handled opt-out via node config, local gate checks with runT1Gate/custom runners, version comparison against existing skills, and atomic writes with ledger skill_write events carrying proposal_id and actor fleet:adopt. Pinned skills are preserved and never overwritten.
