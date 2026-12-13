---
title: "Go dead-code cleanup: what stayed and how to prove removal offline"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_db21d3aa
cost: { minutes: 19, tokens: 115540 }
id: l-5f57c0a0
scope: repo
status: active
replaces: l-a6de48cb
src: agent
touches:
  - core/cmd/trellisd/pane.go
  - core/internal/errs/errs_test.go
---

## Decided
Removed egress credentialRateLimited, isRefusedIP, parseTarget, CheckTunnelURL; package internal/deps; trellisd runPaneCmd; audit DecideAndRecord, Request, failClosed; realm ReasonFromOpenErr, PeerRejectedEvent; errs Meaning, Specs, AllCodes, AllSpecs; events AllKinds, IsValidKind; vault unprotectKey; broker helperRun. trail callers reports no symbol for each.
Kept, because removing them means editing test files the card did not own: audit Decode (with kindsOf, contains) and WithPermitSampleN (broker/service_test.go, api/gen/audit_api_test.go), errs IsValidCode (api/api_test.go), events PayloadFields (vault/vault_test.go), sandbox Wrap, WrapCommand, wrapCommandOS (sandbox_linux_test.go, sandbox_privileged_linux_test.go). supervisor ResolveExtraHandleArgs and formatExtraHandles are live on Windows (launch_windows.go), so they are not dead at all: a linux-only deadcode run flags them wrongly.
## Proof
staticcheck -checks U1000 and deadcode ./cmd/... ./e2e/..., linux and GOOS=windows, before and after: the removed names are gone, only the kept ones remain. Owned files 7502 -> 7128 lines.
## Watch out
staticcheck builds offline from the module cache: GOBIN=<scratch> GOPROXY=file://$(go env GOMODCACHE)/cache/download GOSUMDB=off go install honnef.co/go/tools/cmd/staticcheck@v0.8.2. A comment in egress/egress.go still names credentialRateLimited (file not owned). fleetd mustJSON is still reported unused.
