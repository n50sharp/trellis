---
title: "Nous Portal is for core's token manager only: agents and plugins forbidden, https only"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_5fc35564
cost: { minutes: 1, tokens: 1869 }
id: l-589afdc9
scope: repo
status: active
src: agent
touches:
  - policy/default.cedar
  - core/internal/policy/policy_test.go
---

Decided (R190): policy/default.cedar forbid-nous-portal-agents refuses Agent and Plugin principals for net.request and secret.use to portal.nousresearch.com, any scheme including a pane tunnel; forbid-nous-portal-not-https refuses every principal whose scheme is missing or not https. Why: Nous refresh tokens are single use and a reuse revokes the whole login, so only the overlord's token manager may ever call the portal. The inference-api.nousresearch.com rules (permit-agent-core-net, permit-agent-core-secret-use) stay as they were. Tests: policy/golden 69-76 and TestNousPortalOnlyForCore in core/internal/policy/policy_test.go. Ruled out: writing the core permit inside default.cedar alone. Core principals (core:<x>) map to Unknown in policy.go mapPrincipalEntityType, the schema (policy/schema.cedarschema and its copy core/internal/policy/builtin/schema.cedarschema) has no Core entity, net.request appliesTo is [Agent, Plugin, Human] and compilePolicySet validates strict, so a 'principal is Core' rule does not compile without a schema and mapping change. Also ruled out an unconstrained permit 'unless principal is Agent/Plugin/Human' (fails open for any unknown principal) and node:<host> (Node is not in net.request appliesTo and also names minions). Watch out: golden 75_nous_portal_core_https_not_forbidden expects ask while there is no Core entity; adding the core permit must flip it to permit. The two forbids leave core alone on purpose, because a forbid always wins over a permit. An agent pane cannot open the portal, so the owner signs in from their own browser. Reuse: none; Hermes hermes_cli/auth_nous.py only has the portal URLs and flow, tools/website_policy.py is its own URL blocklist, pi has no Cedar.
