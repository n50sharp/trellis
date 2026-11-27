---
title: "B1 skills: shared folder reaches agents as a per-home mirror owned by the agent"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_824855c4
cost: { minutes: 1, tokens: 35495 }
id: l-a53c1bf7
scope: repo
status: active
replaces: l-61f4e866
src: agent
---

Decided: shared skills folder is <state>/skills (skills_home.ts installStarterSkills once, marker .starter-installed.json so deleted starters stay deleted; upgradeOldToolsets audits a scope_change before writing). SkillStore (skills/src/skills.ts) takes sharedDir, else env TRELLIS_SHARED_SKILLS_DIR, else the mirror <home>/shared-skills. Guidance is SKILLS_GUIDANCE in skills/src/loader.ts inside skillIndex, because loop.ts (card A2) is not ours. Agents are launched by core proc.launch with an explicit env and a sandbox that mounts only workspace/home/aux, so the env var never reaches them: syncSharedSkills (skills_home.ts) copies missing skills both ways between <state>/skills and each <home>/shared-skills. Watch out: the aux runs as root on a Linux install and agents run as their own uid, so the mirror MUST be writable by the agent uid: matchOwner chowns the mirror tree to the owner of the home (no-op when not root) or skill_manage create/patch fails with EACCES. Tests run as one user and cannot catch that, so matchOwner takes injectable deps. Open for the orchestrator: agents.ts could also pass TRELLIS_SHARED_SKILLS_DIR, not needed with the mirror.
