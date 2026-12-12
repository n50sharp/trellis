---
title: trellisd mem line (v1.2.0 M0a)
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_b293d5ce
cost: { minutes: 11, tokens: 73708 }
id: l-017ad180
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/mem_meter_test.go
  - core/internal/api/idem_stats_test.go
  - core/cmd/trellisd/main.go
---

Decided: trellisd writes one 'mem' info line (key=value after the word mem, via srv.Logf like its other lines) at start and every 5 min, from core/cmd/trellisd/mem_meter.go startMemMeter, wired in runServe (main.go) after servePane. Counters come from api.Server.CacheStats (entries + sum of cached result bytes under s.mu), live.Service.SubscriberCount and fleetd.Runtime.SubscriberCount. RSS and CPU are read from /proc (Linux), 0 elsewhere, so one file builds on Windows with no build tags; gomemlimit_mb is debug.SetMemoryLimit(-1) read-back, 0 when unlimited. Ruled out: syscall.Getrusage (not on Windows), a separate pprof endpoint (out of scope, cards m1-m4 fix). Watch out: the first line's cpu_pct is since process start; the meter has its own cancel so the deferred stop cannot deadlock when Serve returns on error before ctx is cancelled; CacheStats walks the whole LRU under s.mu, fine at defaultIdempotencyCap once per 5 min but do not call it per request.
