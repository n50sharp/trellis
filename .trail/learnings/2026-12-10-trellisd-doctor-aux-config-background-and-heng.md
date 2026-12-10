---
title: "trellisd doctor aux, config, background, and warnings checks"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_e0153340
id: l-4a378bc9
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/doctor.go
---

Decided: extended trellisd doctor in core/cmd/trellisd/doctor.go and doctor_aux.go (runDoctorAux, probeAuxService, validateCoreConfigFile, validateAuxConfigFile, evaluateDoctorAgents, probeDoctorWarnings) rather than adding a second CLI doctor. Health vs ready are split into aux_health (socket dial) and aux_ready (agent.list RPC); missing background row fails agents check; --json emits DoctorReport with ok, config, aux, and all checks. Ruled out: failing doctor when aux socket is absent and unflagged, which would break existing 3-check pins in doctor_test.go and doctor_checks_test.go; also ruled out failing when log.tail returns JSON-RPC -32601 because aux-node/src/api.ts does not yet expose log.tail on aux.sock (only fleet.ts inbox does). Watch out: keep core.toml and aux.toml error messages containing both the file path and line number, and remember GOOS=windows go vet requires os.OpenFile pipe fallback instead of unix-only winio calls in shared files.
