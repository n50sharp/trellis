---
title: Browser extension origin and forwarded host on /mission/api/browser/
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_2e0cf4b8
id: l-5b997c0f
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/canvas.go
  - core/internal/fleetd/mission.go
  - core/internal/fleetd/mission_test.go
---

In core/internal/fleetd/canvas.go (canvasSameOrigin, isChromeExtensionOrigin), paths under /mission/api/browser/ accept Origin with scheme chrome-extension and non-empty extension ID plus Sec-Fetch-Site: cross-site, while still requiring canvasOwnHost(q.Host), application/json for non-GET/HEAD, and the tailnet WhoIs owner check (untagged owner device) in missionOwner. All other paths keep the strict same-origin rule. In core/internal/fleetd/mission.go (missionProxy), Rewrite sets X-Forwarded-Host to pr.In.Host and X-Forwarded-Proto to http or https (from pr.In.TLS != nil) before rewriting Host to canvas, and ReverseProxy with FlushInterval: -1 proxies WebSocket 101 upgrades to the aux socket.
