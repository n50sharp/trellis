---
title: "core.toml has one parser, but start-up still reads the file more than once"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_01960413
cost: { minutes: 19, tokens: 162912 }
id: l-c822cdba
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/coreconfig_test.go
  - core/cmd/trellisd/pane_test.go
  - core/internal/budget/config_test.go
  - core/internal/nousauth/nousauth_test.go
---

## Decided
Every Go reader of core.toml now goes through budget.ParseCore (internal/tomlsub) with budget.ReadCore and budget.EachEntry; a missing file reads as empty, so each table parser gives its own defaults. loadCoreConfig (cmd/trellisd/coreconfig.go) reads once and hands [pane] and [fleet] to servePane.
Why: six hand-written line scanners disagreed; the [pane] and [egress] ones refused a quoted value followed by a # comment.

## Tried and ruled out
- Passing Budget and Prototype tables to serveBudget / serveEgress / serveFleet: their signatures live in serve_broker.go, serve_egress.go, fleet.go and are called with a path by fleet_test.go and serve_broker_test.go, all outside this card. So serve still reads the file in those three places and in setServeMemoryLimit (memlimit.go keeps its own scanner).
- Snapshotting [nous] at start: fleetd calls nousauth.ModeFromConfig / ClientIDFromConfig at each use, so an edit applies without a restart. Keep it live.

## Watch out
- One bad TOML line in any table now fails every table reader, so serve does not start (before, only the reader of that table noticed). doctor already reported such a file. Bare words, TRUE, or 1/0 for a boolean are refused; true/false only.
- nousauth falls back to its defaults (subscription, hermes-cli) when the file does not parse.
