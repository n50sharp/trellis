---
title: "Nous N1g accelerated soak test: 500 rotations, restarts between write-back and use, 2 minions, fallback"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_79eeadb4
id: l-79c1283e
scope: repo
status: active
src: agent
touches:
  - core/internal/nousauth/fakeportal_test.go
  - core/internal/nousauth/soak_test.go
---

Decided: core/internal/nousauth/fakeportal_test.go (soakPortal) and core/internal/nousauth/soak_test.go (TestSoak500RefreshesRestartsMinionsAndFallback) drive Manager.Start, Refresher, 2 soakMinion goroutines, and Fallback.Check through 500 single-use rotating refreshes with 2 s access tokens on fakeClock, ~12% transient 5xx/Vercel checkpoints, and ~12% random core restarts triggered on Changed(v) right at SaveTokens write-back before publish/use (reopening vault.Open from disk). Ruled out: real-time 2 s sleeps (500 rotations would exceed the 2 min Ryzen budget; fakeClock keeps the soak fast and deterministic) and restarting mid-HTTP-request (would drop a single-use refresh token between portal rotation and SaveTokens). Watch out: nous_expires_at is RFC3339 (1-second resolution), so Refresher MinTick=500ms, MaxTick=1s, Skew=500ms advances clk.Now() by at least 1 s per refresh so SaveFromOverlord's ExpiresAt.After check always adopts the pushed token; WaitNewer uses a 50ms hold so minions rebind to the reopened *vault.Vault after an overlord restart. Reuse: none - searched ~/.hermes/hermes-agent/{tools,agent,hermes_cli}, aux/node_modules/@earendil-works/pi-*, and trail ask; nothing fits because this tests Kheira's own nousauth Refresher/Minion/Fallback.
