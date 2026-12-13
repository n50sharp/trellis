---
title: N12 delete atomic_file shim and atomicWrite aliases; checkpoints uses aux-sdk
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_a3c7ad0e
id: l-065c56e2
scope: repo
status: active
src: agent
touches:
  - aux/packages/checkpoints/package.json
  - aux/packages/checkpoints/src/store.test.ts
  - aux/packages/checkpoints/src/store.ts
  - aux/packages/fleet/src/minion/update.ts
  - aux/packages/mission/src/canvasstate/state.ts
  - aux/packages/mission/src/chat/work.ts
  - aux/packages/mission/src/learn/seed.ts
  - aux/packages/mission/src/learn/vocab.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/src/plan/skills_sync.ts
---

Decided: deleted aux/packages/tools/src/atomic_file.ts and atomicWrite aliases in tools/src/files.ts and skills/src/common.ts; updated all owned callers in skills, fleet, and mission (including plan/skills_sync.ts) to import atomicWriteFile/atomicWriteJson/atomicWriteJsonSync from @trellis/aux-sdk; added @trellis/aux-sdk workspace:* dep to aux/packages/checkpoints/package.json and replaced checkpoints/src/store.ts private atomicWriteFile with @trellis/aux-sdk atomicWriteFile. Ruled out: editing mission/src/browserext/pairing_store.ts, openapp/service.ts, and rules/drafts.ts because they are outside owns:. Watch out: those 3 unowned mission files still import ../../../tools/src/atomic_file.ts and will need a follow-up card or owns expansion if their modules are loaded at runtime.
