---
title: "N6 Go boundaries: RestartResult defined type and typed AgentLister"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_19add540
id: l-7f1fb4e7
scope: repo
status: active
replaces: l-6dee36c7
src: agent
touches:
  - core/cmd/trellisd/main.go
  - core/internal/api/restart.go
  - schema/v1/core-api.json
  - scripts/api_compat.py
  - core/internal/term/term.go
  - core/internal/term/term_test.go
---

Decided: defined type RestartResult fleetd.RestartResponse in core/internal/api/restart.go (instead of a type alias =) so core/internal/api/gen keeps the documented schema type name RestartResult in schema/v1/core-api.json and scripts/api_compat.py passes; core/cmd/trellisd/main.go casts fleetd.RestartResponse(res) in fleetd.RegisterRestart. Exported term.AgentLister in core/internal/term/term.go and typed Config.Accounts and main.go termAccounts as term.AgentLister instead of any, with var _ term.AgentLister = (*accts)(nil) in core/internal/term/term_test.go. Ruled out: type alias = (renamed RestartResult to fleetd.RestartResponse in schema/v1/core-api.json, breaking api_compat.py) and a third shared package. Watch out: Config.Accounts can still be nil when procSvc is nil, so Runner.agent checks r.cfg.Accounts == nil.
