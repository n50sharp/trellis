---
title: "D25 web tool egress target & vision no-model message"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_bbc4668b
id: l-81f8d4e6
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/fetch.ts
  - aux/packages/agent-runtime/src/vision_mcp_wiring.test.ts
  - aux/packages/tools/src/vision.test.ts
  - aux/packages/tools/src/vision.ts
  - aux/packages/tools/src/vision_model.ts
  - core/internal/egress/egress.go
  - core/internal/egress/egress_test.go
---

makeCoreFetch (aux/packages/agent-runtime/src/fetch.ts) now sends X-Trellis-Target with the full URL when profile=='web' or purpose=='tool', because egressPath strips the scheme/host and [profile.web] is absent on real nodes like ryzen. core/internal/egress/egress.go (Handler.serve) uses X-Trellis-Target for /egress/web/... when toolFetchAllowed(r) is true (synthesizing a transient profile if [profile.web] is absent), checks policy on the target host via hostPolicyRequest, preserves Trellis/<version> User-Agent when omitted, and follows up to 10 GET/HEAD redirects when no secret is injected while re-checking each redirect hop with hostPolicyRequest. Separately, visionTools (aux/packages/tools/src/vision.ts) and createModelVisionBackend (aux/packages/tools/src/vision_model.ts) expose hasModel(agentId) and return NO_VISION_MODEL_MESSAGE ('no model that can read images is set up - add one on the Welcome page / models list') as a plain tool result instead of E_UNAVAILABLE.
