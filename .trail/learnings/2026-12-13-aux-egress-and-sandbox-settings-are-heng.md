---
title: "aux, egress and sandbox settings are read by one TOML subset parser"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_83e99683
cost: { minutes: 22, tokens: 112069 }
id: l-e821b7bc
scope: repo
status: active
src: agent
touches:
  - core/internal/egress/config_test.go
  - core/internal/sandbox/sandbox_test.go
  - core/internal/tomlsub/tomlsub_test.go
  - core/internal/egress/config.go
---

## Decided
core/internal/tomlsub is the doctor's aux.toml parser, moved; egress.Parse, sandbox.ParseConfig and the doctor's core.toml syntax check (validateCoreConfigFile) all call tomlsub.Parse, so one line has one meaning. Doc.Tables keeps every header occurrence in file order because egress must reject a repeated profile and sandbox must still fail on a bad earlier duplicate key; Doc.Table(name) merges, last key wins.
## Tried and ruled out
A map of tables (the old doctor shape): it loses header order and duplicates. Keeping the raw value text for integers: Entry.Int accepts any whole number (1_000, 120.0) instead.
## Watch out
sandbox.toml now rejects what it used to skip: dotted keys (linux.mode = ...), inline tables, unquoted or non-string-array values even under unknown keys. Spec section 8 lists windows.fence and caps.default; write them as [windows] and [caps.default] tables.
egress.UpsertProfile still finds a section only by the literal line [profile.<name>]; a quoted or spaced header is read fine by Parse but would be appended twice by the writer.
The other core.toml readers and frontdoor_setup.go were left alone (cards n2b and out of scope).
