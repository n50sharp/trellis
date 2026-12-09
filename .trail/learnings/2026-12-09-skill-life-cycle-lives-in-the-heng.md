---
title: "Skill life cycle lives in the usage sidecar, and created_by is stamped by a hook on SkillStore.manage"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_ea9ede1d
cost: { minutes: 16, tokens: 219764 }
id: l-65cbbfec
scope: repo
status: active
src: agent
touches:
  - aux/packages/skills/src/curator.test.ts
  - aux/packages/skills/src/curator.ts
  - aux/packages/agent-runtime/src/review.ts
  - aux/packages/aux-node/src/skills_home.ts
  - aux/packages/skills/src/adopt.ts
  - aux/packages/skills/src/provenance.ts
  - aux/packages/skills/src/usage.ts
  - aux/packages/skills/src/usage.test.ts
  - aux/packages/skills/src/skills.ts
  - aux/packages/agent-runtime/src/loop.ts
---

## Decided
- v1.1.0 C5: the life cycle active -> stale -> archived is state in <skills dir>.usage.json (skills/src/usage.ts), not a stale: true line in SKILL.md. curator.ts runCurator step 4 is a port of Hermes agent/curator.py apply_automatic_transitions: N=30 days unused -> stale, M=90 -> archived via store.manage archive (.archive, never deleted), used again -> active, never used and younger than N -> untouched. Only created_by agent or review is archived, and never a learned: true skill; pinned and explore_method skills are skipped entirely.
- The record shape is Hermes tools/skill_usage.py (_empty_record, bump_use, bump_patch, record_created, set_state): use_count, view_count, patch_count, last_used_at, created_at, created_by, state, state_at, pinned, first_seen_at. The B2 names (count, last_used, patches, last_patched, agent_created) are still written beside them because skills.ts skills_list, aux-node wire_learn and older nodes read them. readUsage/normalizeRecord accept both shapes.
- created_by comes from a write origin in AsyncLocalStorage (skills/src/provenance.ts, port of Hermes tools/skill_provenance.py ContextVar). Default origin is agent; review.ts runReview wraps every tool call in withWriteOrigin('review'); adopt.ts records fleet on op create; aux-node installStarterSkills records starter (updateUsageSync, atomicWriteFileSync).
- Migration for skills made before C5: curator step 2 fills created_by with inferCreatedBy (starter marker .starter-installed.json, learned/explore_method -> learn, ledger hints from creatorsFromLedger: actor fleet:* -> fleet, lane curation -> review, else agent; nothing known -> unknown, never archived). It sets created_at from the SKILL.md mtime and first_seen_at = now; the archive clock is max(last activity or created_at, first_seen_at), so an old skill is never archived the first time the curator sees it.
- A recordUse flips stale -> active in the same write (no extra cost); the curator also reactivates.
## Tried and ruled out
- Stamping created_by inside SkillStore.create: skills.ts was not in the card's owns. provenance.ts installCreateHook wraps SkillStore.prototype.manage once per process (Symbol guard) and queues recordCreated without awaiting it, so an in-turn create is not slower. A card that owns skills.ts should move those lines into SkillStore.create and delete installCreateHook.
- Per-skill 'migrated' actions for the created_by fill: they broke the D110a rule that nothing is reported for an explore skill (curator_explore.test.ts); it is one summary action per folder now.
## Watch out
- The hook is only installed when provenance.ts is loaded (curator.ts imports it, and index.ts exports curator.ts). Code that imports skills.ts directly without the package index gets no created_by at create; the migration then infers it.
- Agents run with sharedDir = <home>/shared-skills, so their creates land in <home>/shared-skills.usage.json; syncSharedSkills does not copy sidecar records to <state>/skills.usage.json (C9/C10 owner page should read the right one or C18 should fold them).
- creatorsFromLedger needs lane or actor on skill_write events; the curator gets no ledger hints until C18 passes them (opts.hints). Without them old agent skills are unknown and never archived (the safe side).
- Removing an old stale: true line patches SKILL.md once through store.manage, which bumps the version.
