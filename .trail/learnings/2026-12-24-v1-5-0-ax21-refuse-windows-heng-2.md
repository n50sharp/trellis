---
title: "v1.5.0 ax21: refuse Windows-reserved names only for new skills and files"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_49e4de60
id: l-eef9dc5b
scope: repo
status: active
replaces: l-a97b81e3
src: agent
touches:
  - auxiliary/packages/mission/src/plan/skills_sync.ts
  - auxiliary/packages/skills/src/adopt.ts
  - auxiliary/packages/skills/src/skills.ts
---

Decided: reuse isWindowsReservedName and windowsReservedNameMessage from @trellis/aux-sdk with no second list in three places: (1) auxiliary/packages/skills/src/adopt.ts (createSkillAdopter) checks !existing for both the skill name and every path segment of files, logging the message via deps.log and skipping before ledger append or disk write; updates to an existing skill under such a name still work. (2) auxiliary/packages/mission/src/plan/skills_sync.ts (checkWorkflowPackage, checkPackage) accept { allowReservedName?: boolean } and refuse a Windows-reserved name only when allowReservedName is false: install() checks locals for rawUid before calling checkPackage, pull() passes allowReservedName: Boolean(ix.skills[x.uid]), and push() passes allowReservedName: true on the realm's stored package.json so already-held workflow skills named con continue to pull, push, and update. (3) auxiliary/packages/skills/src/skills.ts (writeFile) checks path segments only when readIfExists(target) === null so existing files can still be updated. Ruled out: unconditional reserved-name rejection in checkWorkflowPackage (it blocked updates to already-held workflow skills in install, pull, and push); adding a second reserved-name list.
