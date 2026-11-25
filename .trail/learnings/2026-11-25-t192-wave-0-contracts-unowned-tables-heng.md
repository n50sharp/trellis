---
title: "T192 wave-0 contracts: unowned tables and import cycle"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_4f268176
cost: { minutes: 12, tokens: 149530 }
id: l-0362667f
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/main.go
  - core/internal/api/api.go
  - core/internal/api/gen/main.go
  - core/internal/api/ui.go
  - core/internal/api/ui_test.go
  - core/internal/fleetd/frontdoor_setup.go
  - core/internal/fleetd/invite.go
  - core/internal/fleetd/invites_api.go
  - core/internal/term/term.go
  - schema/v1/core-api.json
---

Decided: term.run and fleet.invites live in api/ui.go; InviteRow/InvitesResult are defined in fleetd/invites_api.go (api already imports fleetd, so fleetd cannot import api) and api.InviteLister takes fleetd.InvitesResult. term.Config.Accounts is 'any' because proc imports api and api imports term (cycle); T195 should define a term-local interface. Ruled out: leaving exact-count tables untouched: fleet/kinds_test.go, events/events_test.go and api/gen/main.go (implementedMethods binds core-api.json) list every kind/method and had to gain the new entries though they are not on the owns line. Watch out: core-api.json is generated (go run ./internal/api/gen), never hand edit; ledger.append redacts terminal_* payloads with Server.Redact, which serveEgress sets, so main.go must build the Runner after it.
