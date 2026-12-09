---
title: learned and explore skills are stamped learn from their frontmatter
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_ea9ede1d
cost: { minutes: 3, tokens: 55294 }
id: l-6eeae8c7
scope: repo
status: active
src: agent
touches:
  - aux/packages/skills/src/usage.test.ts
  - aux/packages/skills/src/provenance.ts
---

## Decided
- v1.1.0 C5 rework: Watch/Learn and explore create skills through aux-node/src/wire_learn.ts learnStorePort.create -> SkillStore.manage with no withWriteOrigin around it, so the create hook stamped created_by agent and the record stayed wrong for good (curator step 2 only infers created_by for records that have none). skills/src/provenance.ts createOrigin(content) now decides the stamp: an origin set by withWriteOrigin wins; with none set, content whose frontmatter says learned: true or explore_method: true is learn; anything else agent. inferCreatedBy (the migration) shares the same isLearnedFrontmatter check.
## Tried and ruled out
- Wrapping learnStorePort.create in withWriteOrigin('learn'): wire_learn.ts is not in this card's owns. The frontmatter check covers both Watch/Learn and explore (exploreFiles) without touching aux-node.
## Watch out
- An explicit origin beats the frontmatter: a review-run create of a learned: true skill is review. A card that owns wire_learn.ts may still add withWriteOrigin('learn') there; the result is the same.
- skills.ts skills_list still shows (stale) only from SKILL.md frontmatter, and C5 no longer writes that line, so the sidecar stale state is invisible to the model until the card owning skills.ts (or C9/C10) reads usage.json state.
