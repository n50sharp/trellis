---
title: "D3: egress User-Agent and aux model-list access"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_45fd84a9
id: l-8ef4e544
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/models_catalog.test.ts
  - core/internal/egress/egress.go
  - core/internal/egress/egress_test.go
---

core/internal/egress/egress.go (serve): (1) Set User-Agent to Trellis/<version.Version> (+https://trellis) via defaultUserAgent() when the caller omits or blanks User-Agent, avoiding Go-http-client/1.1 (which Cloudflare blocked with 403 on Nous /v1/models) while preserving any caller-supplied User-Agent. (2) Allow principal "aux" through profile agent-list checks via auxModelListAllowed() only for GET .../v1/models (or models) with X-Trellis-Purpose: model, so older missioner-only profiles still work for model discovery while remaining policy-checked and ledger-audited. Verified in core/internal/egress/egress_test.go and aux/packages/aux-node/src/models_catalog.test.ts.
