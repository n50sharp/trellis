---
title: "One owner profile per machine: node file, mirrors, merge job; bus methods must be listed in agents.ts"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_0964fa66
cost: { minutes: 1, tokens: 2479 }
id: l-a7165116
scope: repo
status: active
replaces: l-0231f343
src: agent
---

Decided: <state>/owner/USER.md is the one profile (aux-node/src/owner_profile.ts). Agents send notes file=user ops through skills/src/notes.ts Notes option userWrite -> loop.ts ownerProfileWrite -> bus owner.profile, where OwnerProfile.apply runs the same Notes.apply on the node file, so scan, budget, refusals and the memory_write event stay the Notes ones. While merged.json is missing in <state>/owner, owner.profile answers {local:true} and userWrite returns null, so the agent writes its own copy. The merge is bus owner.migrate (background agent only), called by agent-runtime/src/background/jobs/migrate_profile.ts, which jobs.ts JOB_RUNNERS spreads (MIGRATE_PROFILE_RUNNERS). Exact duplicates use skills notes.ts entryKey (Hermes agent/learning_graph.py memory_fingerprint). Mirror runs on skills_home.ts startSkillsSync and after each edit, never awaited by the reply. OwnerProfile serialises apply/migrate/mirror on one promise chain. Ruled out: letting the background agent read homes itself (sandbox rule, design 6.2); cutting entries when over budget (keep all, flag 'over budget, please trim'). Watch out: (1) a handler in wire_services.ts ServicesHandle.busHandlers is reachable by an agent only if its method name is also in agents.ts BUS_EXTENSION_METHODS: the agent socket registers only listed names, anything else is JSON-RPC -32601, and loop.ts ownerProfileWrite reads -32601 as 'not merged' and silently keeps the per-agent copy. owner_profile.test.ts 'C8 wire' drives owner.profile and owner.migrate through a real AgentManager socket; tests that call svc.apply directly cannot catch a missing entry. (2) A job kind missing from jobs.ts JOB_RUNNERS ends 'skipped: no runner' in runtime.ts; migrate_profile.test.ts runs rt.once() with the default runners to guard it. (3) memory.ts notesWrite (bus notes.write, background review) writes file=user into the agent's home copy; mirrorOwnerProfile folds added entries back, but a remove made that way is undone by the next mirror. Routing notes.write user ops to the node file is C9/C15 work (design 6.9). (4) ownerProfileFor uses TRELLIS_AGENT_HOMES / per-OS default like memory.ts defaultAgentHome.
