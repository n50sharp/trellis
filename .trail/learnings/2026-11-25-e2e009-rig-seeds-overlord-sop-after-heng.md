---
title: e2e009 rig seeds overlord SOP after agent create
author: Heng
date: 2026-11-25
branch: main
id: l-583d6a5d
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/rig_test.go
---

decided: setupOverlord writes /var/lib/trellis/agents/overlord/skills/sop-e2e-all only AFTER 'trellisd ctl agent create', then chown -R --reference=<home> so the seed matches the 0700 agent-owned home. Cause: T156 (387563c) mkdir'd the skills dir before agent create; accounts_linux.go createSecuredAgentDir uses os.Mkdir and returns E_CONFLICT 'directory already exists', so the whole suite died at setup (and node invite then failed with E_UNAVAILABLE). ruled out: aux code (skills loader.ts tolerates ENOENT, adopt.ts mkdirs only on install, skills.ts only on write; aux starts after create anyway). watch out: never pre-create an agent home in a rig; and don't relax core to accept an existing dir. Proven by live run s13fix1: S1-S6 PASS.
