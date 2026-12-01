---
title: D25 web tool egress target; vision no-model answers now first/again (R87)
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_a1fd4915
cost: { minutes: 1, tokens: 2568 }
id: l-a1457f9f
scope: repo
status: active
replaces: l-81f8d4e6
src: agent
touches:
  - aux/packages/agent-runtime/src/fetch.ts
  - core/internal/egress/egress.go
  - aux/packages/tools/src/vision.ts
---

makeCoreFetch (aux/packages/agent-runtime/src/fetch.ts) sends X-Trellis-Target with the full URL when profile=='web' or purpose=='tool', because egressPath strips the scheme/host and [profile.web] is absent on real nodes like ryzen. core/internal/egress/egress.go (Handler.serve) uses X-Trellis-Target for /egress/web/... when toolFetchAllowed(r) is true (synthesizing a transient profile if [profile.web] is absent), checks policy on the target host via hostPolicyRequest, preserves Trellis/<version> User-Agent when omitted, and follows up to 10 GET/HEAD redirects when no secret is injected while re-checking each redirect hop with hostPolicyRequest. Vision (changed by R87, replaces the old claim that the tool returns NO_VISION_MODEL_MESSAGE): visionTools (aux/packages/tools/src/vision.ts) and createModelVisionBackend (vision_model.ts) expose hasModel(agentId). With no model the tool does NOT return NO_VISION_MODEL_MESSAGE any more; it returns a plain tool result (not E_UNAVAILABLE) through noModelAnswer(ctx): NO_VISION_FIRST_MESSAGE the first time in a turn, NO_VISION_AGAIN_MESSAGE later, with no backend call. NO_VISION_MODEL_MESSAGE is still what the backend analyze() throws. Counting and blocking after 3 answers lives in agent-runtime/src/loop.ts.
