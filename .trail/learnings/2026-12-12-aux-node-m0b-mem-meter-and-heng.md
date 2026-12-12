---
title: aux-node M0b mem_meter and CoreClient stats
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_a1281cae
id: l-641bd926
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/main.ts
  - aux/packages/aux-sdk/src/client.ts
---

Decided: added per-method call and rxBytes Map counters to CoreClient (aux/packages/aux-sdk/src/client.ts) with stats(reset=false) returning a snapshot and clearing when reset=true, avoiding changes to aux-sdk/src/index.ts. Added startMemMeter in aux/packages/aux-node/src/mem_meter.ts emitting one 'mem' info line at start and every 5 min (rss_mb, heap_mb, sys_mb, heap_used_mb, heap_total_mb, external_mb, array_buffers_mb, cpu_pct, elu, rpc_per_min, rpc_top) with an unrefed interval timer wired in aux/packages/aux-node/src/main.ts. Ruled out: polling or separate worker threads. Watch out: declare memMeter before startPanes/startServices in main.ts so closeAuxApi() on early startup errors never hits TDZ.
