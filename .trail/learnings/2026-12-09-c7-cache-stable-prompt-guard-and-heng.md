---
title: C7 cache-stable prompt guard and prefix_divergence
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_d7583d91
id: l-9cf53a9e
scope: repo
status: active
src: agent
touches:
  - aux/packages/context/src/prefix_stable.test.ts
  - aux/packages/agent-runtime/src/prefix_stable.test.ts
  - aux/packages/agent-runtime/src/prefix_divergence.ts
---

decided: Added C7 guard tests in aux/packages/context/src/prefix_stable.test.ts and aux/packages/agent-runtime/src/prefix_stable.test.ts, plus aux/packages/agent-runtime/src/prefix_divergence.ts (ported from Hermes agent/prompt_cache_lifecycle/divergence.py request_pieces, diverged_at -> requestPieces, divergedAt). Verified that 5 mixed turns (different recalls, notes add, skill_manage create) keep the exact same model/tools/system prefix hash and extend previous requests with divergedAt === 'none', while cache_hit is recorded in turn_outcome. ruled out: Copying Hermes warmer.py / economics.py cache keep-alives (out of scope per card). watch out: In JS, empty arrays/objects are truthy unlike Python, so requestPieces checks hasValue() before emitting tools/system pieces; also ContextCompiler.addContext stages nextPrefix for the next epoch without mutating the active epoch prefix.
