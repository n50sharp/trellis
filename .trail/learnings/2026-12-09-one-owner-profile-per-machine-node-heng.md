---
title: "One owner profile per machine: node file, read-only mirrors, merge as a background job"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_0964fa66
cost: { minutes: 12, tokens: 220510 }
id: l-0231f343
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/background/jobs/migrate_profile.test.ts
  - aux/packages/agent-runtime/src/prefix_stable.test.ts
  - aux/packages/aux-node/src/owner_profile.test.ts
  - aux/packages/skills/src/notes.test.ts
  - aux/packages/aux-node/src/owner_profile.ts
  - aux/packages/agent-runtime/src/background/jobs/migrate_profile.ts
  - aux/packages/agent-runtime/src/background/jobs/health_rollback.ts
  - aux/packages/agent-runtime/src/background/jobs.ts
  - aux/packages/skills/src/notes.ts
  - aux/packages/aux-node/src/memory.ts
---

Decided: <state>/owner/USER.md is the one profile (aux-node/src/owner_profile.ts). Agents send notes file=user ops through skills/src/notes.ts Notes option userWrite -> loop.ts ownerProfileWrite -> bus owner.profile, where OwnerProfile.apply runs the same Notes.apply on the node file (Notes option dir points it at <state>/owner), so scan, budget, refusals and the memory_write event are unchanged. Before the merge owner.profile answers {local:true} and userWrite returns null, so the agent keeps writing its own copy (also when aux-node has no owner.profile method: -32601 / 'method not found'). The merge is bus owner.migrate (background agent only) called by agent-runtime/src/background/jobs/migrate_profile.ts; merged.json in <state>/owner marks it done. Exact duplicates use skills notes.ts entryKey (Hermes agent/learning_graph.py memory_fingerprint: sha256 of normalised text, 12 hex; BOM/CRLF folded like tools/memory_tool_store.py utf-8-sig). Mirror runs on skills_home.ts startSkillsSync (new extra hook) and after each edit, not awaited by the reply. OwnerProfile serialises apply/migrate/mirror on one promise chain so two agents' edits never overwrite each other. Ruled out: letting the background agent read homes itself (sandbox rule, design 6.2); cutting entries when over budget (owner rule: keep all, flag 'over budget, please trim' via profileStatus and merged.json). Watch out: (1) memory.ts notesWrite (bus notes.write, background review) still writes file=user into the agent's home copy; mirrorOwnerProfile folds entries a home gained since its last mirror (sidecar .USER.md.mirror) into the node file before overwriting, so they are kept, but a remove made that way is undone by the next mirror. (2) MIGRATE_PROFILE_RUNNERS is exported but jobs.ts JOB_RUNNERS (not owned by C8) must spread it; until then the runtime skips the install job as 'no runner' and the profile stays per agent. (3) wire_services.ts prepareSkillsHome keeps the old homes default for skills; ownerProfileFor uses TRELLIS_AGENT_HOMES / per-OS default like memory.ts defaultAgentHome.
