---
title: "N12 delete atomic_file shim and atomicWrite aliases; checkpoints uses @trellis/aux-sdk"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_a3c7ad0e
id: l-ebc3465b
scope: repo
status: active
replaces: l-666dcc40
src: agent
touches:
  - aux/packages/checkpoints/package.json
  - aux/packages/checkpoints/src/store.ts
---

Decided: deleted aux/packages/tools/src/atomic_file.ts and atomicWrite aliases in tools/src/files.ts and skills/src/common.ts; updated all callers in skills, fleet, and mission (including plan/skills_sync.ts, browserext/pairing_store.ts, openapp/service.ts, rules/drafts.ts) to import atomicWriteFile/atomicWriteJson/atomicWriteJsonSync from @trellis/aux-sdk; added @trellis/aux-sdk workspace:* dependency to aux/packages/checkpoints/package.json and imported atomicWriteFile from @trellis/aux-sdk in aux/packages/checkpoints/src/store.ts. Ruled out: relative cross-package import ../../aux-sdk/src/atomic_file.ts in checkpoints/src/store.ts. Watch out: ryzen-test.sh tests committed HEAD, so commit before running kheira-accept.
