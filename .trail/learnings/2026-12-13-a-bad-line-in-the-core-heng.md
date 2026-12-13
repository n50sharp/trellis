---
title: "A bad line in the core config only matters to the table it sits in, and serve reads the file once"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_01960413
cost: { minutes: 8, tokens: 188386 }
id: l-42d4170a
scope: repo
status: active
replaces: l-c822cdba
src: agent
touches:
  - core/cmd/trellisd/coreconfig_test.go
  - core/cmd/trellisd/coreconfig.go
  - core/cmd/trellisd/fleet.go
  - core/cmd/trellisd/fleet_test.go
  - core/cmd/trellisd/main.go
  - core/cmd/trellisd/memlimit.go
  - core/cmd/trellisd/memlimit_test.go
  - core/cmd/trellisd/pane.go
  - core/cmd/trellisd/pane_test.go
  - core/cmd/trellisd/prototype.go
---

## Decided
serve reads core.toml once (loadCoreConfig in cmd/trellisd/coreconfig.go) and hands each start step its own table. budget.ParseCore (internal/budget/config.go) is the only line reader: it takes each line through internal/tomlsub one at a time and never fails. A line tomlsub refuses is logged by number and stays listed in its table, so only the owning table can reject it, with the old message. Booleans are read from the raw text with strconv.ParseBool (1/0, TRUE/FALSE), and bare [nous] values are still accepted.
Why: the owner rule is no visible behaviour change; parsing the whole file at once made one typo anywhere stop the core.
## Tried and ruled out
- tomlsub.Parse on the whole file: refuses TRUE, bare words and unrelated junk that the old readers took or ignored.
- Skipping bad lines inside an owned table too: a mistyped budget limit would silently mean no limit, and the old code refused to start there.
- A Nous field in coreConfig: nousauth reads [nous] at every use so edits apply without a restart.
- Logging tomlsub's reason: it quotes the line's value, which could be a pasted key.
## Watch out
- cmd/trellisd/serve_egress_test.go still calls serveEgress with a path; it is now a test helper in coreconfig_test.go over wireEgress.
- TestCoreTOMLReadOncePerServeStart counts opens with a named pipe as core.toml: any new start-up reader of that file fails it.
- doctor (validateCoreConfigFile) parses the whole file strictly, so it still reports a line that serve accepts, such as TRUE.
