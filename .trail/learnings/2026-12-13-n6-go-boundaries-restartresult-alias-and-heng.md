---
title: "N6 Go boundaries: RestartResult alias and typed AgentLister"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_19add540
id: l-6dee36c7
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/main.go
  - core/internal/api/restart.go
  - core/internal/term/term.go
  - core/internal/term/term_test.go
---

Decided: aliased api.RestartResult = fleetd.RestartResponse in core/internal/api/restart.go instead of duplicating the struct, removing both conversion closures in core/cmd/trellisd/main.go (runServe). Exported term.AgentLister in core/internal/term/term.go and typed Config.Accounts and main.go termAccounts as term.AgentLister instead of any, with a compile-time assertion var _ term.AgentLister = (*accts)(nil) in core/internal/term/term_test.go. Ruled out: defining a third shared package, since api already imports fleetd without cycle. Watch out: Config.Accounts can still be nil when procSvc is nil, so Runner.agent checks r.cfg.Accounts == nil.
