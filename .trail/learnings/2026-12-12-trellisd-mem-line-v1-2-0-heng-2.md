---
title: "trellisd mem line (v1.2.0 M0a), stop cancels itself"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_b293d5ce
cost: { minutes: 19, tokens: 18852 }
id: l-5100a7da
scope: repo
status: active
replaces: l-017ad180
src: agent
touches:
  - core/cmd/trellisd/main.go
  - core/cmd/trellisd/mem_meter.go
  - core/internal/api/api.go
  - core/internal/fleetd/ops.go
  - core/internal/live/service.go
---

Decided: trellisd writes one 'mem' info line (key=value after the word mem, via srv.Logf like its other lines) at start and every 5 min, from core/cmd/trellisd/mem_meter.go startMemMeter, wired in runServe (main.go) after servePane. Counters come from api.Server.CacheStats (entries + sum of cached result bytes under s.mu), live.Service.SubscriberCount and fleetd.Runtime.SubscriberCount. RSS and CPU are read from /proc (Linux), 0 elsewhere, so one file builds on Windows with no build tags; gomemlimit_mb is debug.SetMemoryLimit(-1) read-back, 0 when unlimited. Ruled out: syscall.Getrusage (not on Windows), a pprof endpoint (cards m1-m4 fix). Watch out: the returned stop() cancels the meter's own context before waiting. The first version waited on the caller's ctx, so 'defer stop()' placed after 'defer cancel()' deadlocked and the cmd/trellisd package hit the 10 min go test timeout on Ryzen. First line's cpu_pct is since process start. CacheStats walks the whole LRU under s.mu: fine once per 5 min, never call it per request.
