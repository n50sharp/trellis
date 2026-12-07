---
title: "state files are saved with aux-sdk atomicWrite, never temp+rename by hand"
author: Heng
date: 2026-12-07
branch: v1013-r162
id: l-707cee59
scope: repo
status: active
src: agent
---

Decided: every aux state file write (assist.json and its sessions and usage files, fleet_status, fast_route, the agent toml in config.ts, agent_profiles, models_catalog, plan_journal, the fast today file) goes through atomicWriteFile or atomicWriteJson (and the Sync twins) from @trellis/aux-sdk (aux-sdk/src/atomic_file.ts; tools/src/atomic_file.ts re-exports it). Why: on Windows a rename over a file another handle holds (a reader, antivirus, the indexer) fails with EPERM, EACCES or EBUSY, and the owner saw the raw EPERM in chat; the helper retries the rename 10 times over about a second, falls back to writing the target in place, and always removes its temp file. Watch out: shared code goes in aux-sdk, not tools, because mission and aux-node do not depend on tools and a relative ../../tools import breaks inside node_modules; the Sync retry sleeps with Atomics.wait, so keep it off hot request paths. Test with the io and retry options (a fake rename that throws EPERM); the real error cannot happen on Linux.
