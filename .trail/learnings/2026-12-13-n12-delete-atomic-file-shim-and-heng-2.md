---
title: N12 delete atomic_file shim and atomicWrite aliases; checkpoints uses aux-sdk
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_a3c7ad0e
id: l-666dcc40
scope: repo
status: active
replaces: l-065c56e2
src: agent
touches:
  - aux/packages/checkpoints/package.json
---

Decided: deleted aux/packages/tools/src/atomic_file.ts and atomicWrite aliases in tools/src/files.ts and skills/src/common.ts; updated all callers in skills, fleet, and mission (including plan/skills_sync.ts, browserext/pairing_store.ts, openapp/service.ts, rules/drafts.ts) to import atomicWriteFile/atomicWriteJson/atomicWriteJsonSync from @trellis/aux-sdk; reverted @trellis/aux-sdk from aux/packages/checkpoints/package.json and imported atomicWriteFile from ../../aux-sdk/src/atomic_file.ts in checkpoints/src/store.ts so no lockfile/install change is needed. Ruled out: adding @trellis/aux-sdk to checkpoints/package.json. Watch out: ryzen-test.sh tests committed HEAD, so commit before running kheira-accept.
