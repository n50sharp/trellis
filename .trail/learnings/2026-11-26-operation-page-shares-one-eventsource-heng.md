---
title: Operation page shares one EventSource
author: Heng
date: 2026-11-26
branch: demo-fixes
id: l-a283dca8
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.mjs
---

decided: static/shared-es.mjs (makeSharedEventSource) wraps the EventSource passed to the Operation page components, so the six components that each opened /mission/api/stream share ONE connection per URL (listeners multiplexed, closed when the last user closes). Found on the real ryzen over the tailnet front door (HTTP/1.1): six open SSE streams used all six browser connections per host, so the terminal POST /mission/api/terminal never got a response and the page looked dead (curl answered in 50 ms). watch out: components must only use addEventListener and close on the source (all 15 current uses do); a component needing onmessage/readyState transitions has to be added to shared-es.mjs first. Pages other than operate.html open fewer streams and are unchanged.
