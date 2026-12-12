---
title: One shared e2e harness (e2ekit) with per-spec bindings instead of copied helpers
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_60feb06e
cost: { minutes: 30, tokens: 160571 }
id: l-4ca28cc7
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2ekit/kit_test.go
  - core/e2e/e2ekit/lxd_windows.go
  - core/internal/supervisor/launch_privileged_windows_test.go
  - core/e2e/e2e009/helpers_linux_test.go
  - core/e2e/e2e009/harness_test.go
---

Decided: core/e2e/e2ekit (//go:build e2e, non-test package) holds the e2e009 versions of the copied harness (WaitUntil, ledger helpers, repo/release/LXD discovery, join-arg parsing, StartRawTSNet, StripSDKTypes, canvas stream reader, CallBoxRPC, LXDBox + Windows stubs in lxd_windows.go, FakeUpstream, win-lane helpers). Each spec binds the old lower-case names in kit_test.go (var x = e2ekit.X, type lxdBox = e2ekit.LXDBox) so scenario files only changed box/upstream method calls to the exported names (.MustExec, .WriteFile, .Name ...). Where a suite behaved differently it keeps a thin wrapper: waitUntil poll 100 ms (e2e005) / 200 ms (e2e006, e2e007) via WaitUntilEvery; logoutTailnetState(t, ...) in 006/007; e2e005 stripSDKTypes looks node up on PATH; FakeUpstream takes a MarkerRule (e2e008 LatestTurn: last marker of the latest prompt; e2e009 first marker in all text). The Windows throwaway-account helpers of fence and supervisor privileged tests live once in internal/testutil/winpriv (CreateThrowawayUser takes the account comment). Ruled out: merging e2e006/e2e007 fleetNode/coord (tied to e6Env/e7Env, different CLI args, config fields and timeouts), the e2e005/e2e007 format-aware fake upstream, e2e006 lxdBox (pushFile with mode) and requirePrivileged of 005-007 (root only, no TRELLIS_E2E_NONROOT): each would change what that suite does; they are listed with the reason in e2ekit keptCopies. Watch out: TestUnit_NoCopiedHarness (e2ekit/kit_test.go) fails when a spec declares a func/type with a kit name (or a method of a kit type) whose body does not call e2ekit, unless keptCopies names it; a method cannot be added to an aliased kit type from a spec, so e2e007's box.restart became restartBox(t, box). LogoutTailnetState is real on Windows too (e2e009 had a no-op stub; 006/007 had the real one). Line count: specs 27,587 -> 24,927, kit 1,233; fence+supervisor windows tests 1,229 -> 550 + winpriv 367.
