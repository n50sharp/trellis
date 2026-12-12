---
title: trellisd soft memory limit 1 GiB
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_60dea647
cost: { minutes: 3, tokens: 51521 }
id: l-3d8df392
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/main.go
---

Decided: runServe (core/cmd/trellisd/main.go) calls setServeMemoryLimit (memlimit.go) right after flag checks: GOMEMLIMIT env set -> untouched; else debug.SetMemoryLimit([core] memory_limit_mb in the core config, default 1024 MiB); 0/negative -> default. GOGC stays 100. Own tiny [core] parser (parseMemoryLimitMB) because budget.ParseConfig and parsePaneConfig each skip sections they do not own, so adding a [core] table breaks neither. Bad value in config is logged and the default used (an optional tuning key must not stop the core). Ruled out: failing serve on a bad value; touching GOGC (out of scope). Watch out: the limit is soft, it never kills; if live heap exceeds it the GC just runs often (CPU), so it must stay after the retention fixes m1/m3. The 'mem' line gomemlimit_mb (mem_meter.go) reads it back: expect 1024.
