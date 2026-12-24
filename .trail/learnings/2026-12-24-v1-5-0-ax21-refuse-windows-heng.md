---
title: "v1.5.0 ax21: refuse Windows-reserved names in adopt, workflow sync and writeFile"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_49e4de60
id: l-a97b81e3
scope: repo
status: active
src: agent
touches:
  - auxiliary/packages/mission/src/plan/skills_sync.test.ts
  - auxiliary/packages/mission/src/plan/skills_sync.ts
  - auxiliary/packages/skills/src/adopt.test.ts
  - auxiliary/packages/skills/src/adopt.ts
  - auxiliary/packages/skills/src/skills.test.ts
  - auxiliary/packages/skills/src/skills.ts
---

Decided: reuse isWindowsReservedName and windowsReservedNameMessage from @trellis/aux-sdk with no second list in three places: (1) auxiliary/packages/skills/src/adopt.ts (createSkillAdopter) checks !existing for both the skill name and every path segment of files, logging the message via deps.log and skipping before ledger append or disk write; updates to an existing skill under such a name still work. (2) auxiliary/packages/mission/src/plan/skills_sync.ts (checkWorkflowPackage) throws LearnError('E_SHARE_FORMAT', windowsReservedNameMessage(p.skill)) matching share_pack.ts:100. (3) auxiliary/packages/skills/src/skills.ts (writeFile) checks segs only when readIfExists(target) === null so existing files can still be updated. Ruled out: adding a second reserved-name list; refusing updates to already-existing skills or files. Watch out: skills_sync.ts:800 also calls checkPackage when reading a package.json from realmDir, so a previously installed workflow skill with a reserved name would be refused on that read path.
