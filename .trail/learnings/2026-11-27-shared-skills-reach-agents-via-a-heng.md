---
title: Shared skills reach agents via a home mirror
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_824855c4
cost: { minutes: 2, tokens: 46500 }
id: l-61d98059
scope: repo
status: active
src: agent
---

Decided: agents run in a sandbox (core proc.launch builds env from an explicit map, mounts only home/workspace), so TRELLIS_SHARED_SKILLS_DIR set in aux-node never reaches them. SkillStore (skills.ts) now also finds <home>/shared-skills with no env; aux-node syncSharedSkills (skills_home.ts, called from prepareSkillsHome) merges copy-missing both ways between <state>/skills and each agent home's shared-skills at start. Ruled out: symlink (target unmounted in sandbox). Watch out: skills an agent creates propagate only on next aux-node start; proper fix is agents.ts passing the env + a mount (not owned by this card).
