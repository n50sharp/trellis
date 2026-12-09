---
title: "Nous Portal: core calls it directly, Cedar only forbids agents and plain http"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_5fc35564
cost: { minutes: 2, tokens: 45902 }
id: l-fb348094
scope: repo
status: active
replaces: l-589afdc9
src: agent
touches:
  - policy/golden/75_nous_portal_proxy_non_agent_ask.json
  - core/internal/policy/policy_test.go
  - policy/default.cedar
  - core/internal/egress/egress.go
  - core/internal/api/api.go
  - core/internal/fleetd/overlord.go
---

Decided (R190, orchestrator correction 9 Dec): policy/default.cedar forbid-nous-portal-agents refuses Agent and Plugin principals for net.request and secret.use to portal.nousresearch.com (any scheme, pane tunnel included); forbid-nous-portal-not-https refuses every principal whose scheme is missing or not https. There is NO core permit, Core principal or schema change, on purpose: Cedar net.request is only evaluated by the egress proxy for agent, plugin and aux requests (core/internal/egress/egress.go, tunnel.go, core/internal/api/api.go). Core's own token manager (cards N1b/N1d) calls the portal directly with its own http.Client like core/internal/fleetd/overlord.go and join_client.go, never through the proxy and never asking Cedar. Golden 75_nous_portal_proxy_non_agent_ask pins that a non-agent principal sent through the proxy over https gets exactly ask, and TestNousPortalOnlyForCore in core/internal/policy/policy_test.go asserts policy.Ask for it. inference-api.nousresearch.com rules are unchanged (golden 76, test cases). Ruled out: adding a Core entity and 'principal is Core' permit (schema policy/schema.cedarschema has no Core, mapPrincipalEntityType maps core:<x> to Unknown, and it would be dead policy since core never asks Cedar); an unconstrained permit 'unless Agent/Plugin/Human' (fails open); node:<host> permits (names minions, which must never refresh: single-use refresh tokens). Watch out: if core's sign-in code is ever routed through the egress proxy it will be asked, not permitted; keep it on its own http.Client. Minions get no permit (golden 74). Reuse: none; Hermes hermes_cli/auth_nous.py only has the portal URLs and flow, tools/website_policy.py is its own URL blocklist, pi has no Cedar policy.
