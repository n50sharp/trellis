---
title: Probation ends via ConfirmProbation at serve start
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_38d0619e
cost: { minutes: 4, tokens: 68479 }
id: l-4a0d46df
scope: repo
status: active
src: agent
---

Decided: nothing called Manager.Healthy, so staged slots stayed in probation. release.Manager.ConfirmProbation (confirm.go) polls until the persisted ProbationUntil (so a restart resumes the original timer, never confirms early), then calls Healthy once if aux is running (api.Server.AuxStatus), or Failed (rollback+quarantine) on 3 aux reconnects in the window or aux still down at deadline+2m grace. Wired in cmd/trellisd/main.go run() via serveProbation (serve_probation.go), which only builds the release manager when state.json shows ProbationUntil. Ruled out: calling Healthy from a timer inside Manager (it is a no-op before the deadline) and using supervisor.Keeper (not used by trellisd serve). Watch out: Healthy needs the ledger and owner keys, hence serveReleaseManager.
