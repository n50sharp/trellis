---
title: "B1 skills: shared folder via env, toolsets constant, guidance in index"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_824855c4
cost: { minutes: 8, tokens: 123658 }
id: l-61f4e866
scope: repo
status: active
src: agent
touches:
  - scripts/release.sh
  - aux/packages/aux-node/src/skills_home.ts
  - aux/packages/skills/src/skills.ts
  - aux/packages/skills/src/loader.ts
  - aux/packages/aux-node/src/skills_home.test.ts
  - aux/packages/aux-node/src/wire_services.test.ts
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/skills/src/loader.test.ts
  - aux/packages/skills/src/shared.test.ts
---

Decided: shared skills folder is <state>/skills. SkillStore (skills/src/skills.ts) takes sharedDir, else env TRELLIS_SHARED_SKILLS_DIR, because loop.ts (card A2) builds the store via createAgentFiles without it. wire_services.ts prepareSkillsHome sets the env, installs starters once (skills_home.ts installStarterSkills, marker file so deleted ones stay deleted) and upgrades old toolsets (upgradeOldToolsets, audit as scope_change before writing). Guidance is SKILLS_GUIDANCE in skills/src/loader.ts inside skillIndex. Toolset names are registry names: planning=todo, interaction=clarify, web=web_fetch. Watch out: agent_profiles.ts (A2) must use DEFAULT_AGENT_TOOLSETS from skills_home.ts. Ruled out: new gates (Cheng prototype rule). aux-node has no @trellis/tools dep; tests import it by relative path.

Watch out: on a Linux install the aux runs as root and each agent as its own uid, so the shared-skills mirror inside an agent home must be chowned to the home's owner (skills_home.ts matchOwner) or skill_manage fails with EACCES; tests run as one user and cannot see this.
