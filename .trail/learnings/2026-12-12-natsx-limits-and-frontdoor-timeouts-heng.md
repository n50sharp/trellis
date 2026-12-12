---
title: natsx limits and frontdoor timeouts
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_79468f9a
id: l-54c18ea4
scope: repo
status: active
src: agent
touches:
  - core/internal/natsx/server.go
  - core/internal/fleetd/frontdoor_tls.go
---

Decided: in core/internal/natsx/server.go Start(), set MaxPending 8 MiB, WriteDeadline 2s, JetStreamMaxMemory 64 MiB (stored opts on Server for test inspection). In core/internal/fleetd/frontdoor_tls.go, extracted newFrontDoorServer() with ReadHeaderTimeout 5s, ReadTimeout 30s (frontReadTimeout), IdleTimeout 60s (frontIdleTimeout), and deleted unused sniffListener.once. Ruled out: setting WriteTimeout on front-door servers, because the canvas reverse proxy uses FlushInterval -1 to stream God's Eye frames and a WriteTimeout would cut active streams. Watch out for: nats.go client readLoop drains the TCP socket into client-side memory, so slow-consumer tests must stop reading at the raw socket level to trigger server MaxPending.
