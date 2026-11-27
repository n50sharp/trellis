---
title: Browser extension front-door allowlist
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_f79e2733
id: l-225b8bd1
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/canvas.go
  - core/internal/fleetd/mission_test.go
  - aux/packages/browser-ext/src/sidepanel_api.ts
---

In core/internal/fleetd/canvas.go, canvasSameOrigin uses isBrowserExtAllowedPath to allow chrome-extension:// origins (with Sec-Fetch-Site: cross-site and owner WhoIsLogin still enforced in missionOwner) only for /mission/api/browser/*, /mission/api/assist, and /mission/api/assist/* (such as /mission/api/assist/approval), because aux/packages/browser-ext/src/sidepanel_api.ts POSTs /mission/api/assist from a chrome-extension:// origin and previously failed with Assist failed (403). Using exact /mission/api/assist plus slash-terminated /mission/api/assist/ prefix because a bare prefix would otherwise match sibling paths like /mission/api/assistant.
