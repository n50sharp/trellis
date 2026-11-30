---
title: R75-3 Save always goes through the T1 change path
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_435ef9ac
cost: { minutes: 7, tokens: 129157 }
id: l-0046035d
scope: repo
status: active
replaces: l-e7585b3f
src: agent
touches:
  - aux/packages/skills/src/driver.ts
  - aux/packages/mission/src/learn/ops_review.ts
  - aux/packages/aux-node/src/wire_services.test.ts
---

Decided (rework): proposeThroughNode in aux-node/src/wire_services.ts NEVER writes a skills folder. A minion sends its change.propose bus method; the overlord (no such method) feeds its own change intake (createChanges + FleetMemoryStore on stateDir/fleet.db, opened lazily by overlordIntake, only when missions.role is overlord): classify T1, gate re-run, pending ChangeRecord, change_proposed on the ledger; the owner approves in the existing change review. So this replaces the earlier note that said the overlord wrote straight into its skills folder with SkillStore. Files keep skill-relative paths (SKILL.md, ops/<op>.json) because the adopter (skills/src/adopt.ts) writes path.join(skills/<name>, f.path); classifyChange (skills/src/risk.ts) now takes exactly those two shapes as T1 when kind is skill (the minion path was refused 'matches no known path' before). The SKILL.md version is set once, by ops_review.ts save() via bumpPatch; the SkillStore double bump (nextVersion on patch and every write_file) is gone with the store path, and wire_services.test.ts asserts the op_saved version equals the proposed SKILL.md version. Ruled out: editing missions.ts to expose its ChangesService (not in owns) - overlordIntake opens a second FleetMemoryStore on the same fleet.db instead (single process, synchronous statements, so no lock clash); if missions.ts later exposes changes.service, use that and drop the second store. Watch out: the old test stubbed the bus as always ok, so it never hit the real classifier; the new tests run wireChangesMinion's real classify+gate and createChanges. Everything else in the replaced note (synthesis flow, review card, ops/ SKILL_SUBDIRS) still holds.
