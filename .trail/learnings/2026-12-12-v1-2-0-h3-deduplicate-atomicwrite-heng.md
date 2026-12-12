---
title: v1.2.0 H3 deduplicate atomicWrite and uuidv7
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_53c5d148
id: l-0db7c37b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/welcome/welcome.ts
  - aux/packages/mission/src/welcome/isolation.ts
  - aux/packages/aux-node/src/agent_profiles.ts
---

Decided: replaced private atomicWrite/writeAtomic wrappers in aux/packages/mission/src/welcome/welcome.ts, aux/packages/mission/src/welcome/isolation.ts, and aux/packages/aux-node/src/agent_profiles.ts with direct atomicWriteFileSync imports from @trellis/aux-sdk (removing cross-package relative imports from ../../../tools/src/atomic_file.ts in welcome.ts and isolation.ts); deleted aux/packages/scheduler/src/uuidv7.ts and updated scheduler.ts, scheduler.test.ts, and projection.test.ts to import generateUuidV7 from @trellis/aux-sdk. Ruled out: touching checkpoints/src/store.ts (no @trellis/aux-sdk dep) or browser-ext copies. Watch out: kheira-accept runs check-linked-imports.sh which rejects relative cross-package imports, and @trellis/scheduler tests imported ./uuidv7.ts directly so test imports had to be updated alongside deleting uuidv7.ts.
