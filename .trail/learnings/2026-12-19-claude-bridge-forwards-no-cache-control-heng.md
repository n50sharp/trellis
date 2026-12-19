---
title: claude bridge forwards no cache_control marker (k62l)
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_cca5f77d
cost: { minutes: 16, tokens: 102241 }
id: l-4f5dc2eb
scope: repo
status: active
src: agent
touches:
  - core/internal/claudebridge/claudebridge_test.go
  - core/internal/claudebridge/claudebridge.go
---

Decided: claudebridge.stripCacheMarkers (claudebridge.go, replaces k62k's capCacheMarkers) cuts cache_control from every tool and message block; the bridge forwards none. Cause (verified with real claude 2.1.346 + local capture server, subscription login): native puts ttl 1h on its own 3 blocks (system.1, system.2, trailing environment message after the last frame); pi-ai's marker has no ttl (5m) and sat on the last frame BEFORE native's trailing 1h block, so 5m then 1h: 400 'messages.4.content.0.cache_control.ttl: a ttl=1h block must not come after a ttl=5m block'. On an API key login native's blocks carry no ttl (5m), so a forwarded 1h marker would break the same way: the bridge cannot know which login native has, so no forwarded marker is safe. Ruled out: stripping only the ttl (a 5m marker before native's 1h still fails), forcing 1h (fails on API key login), keeping 1 marker as k62k did. Native's trailing marker caches the same prefix (reasoning from the API's prefix rule, not measured). Watch out: the orchestrator's lead had the ttls backwards (forwarded=5m, native=1h). Tests: TestForwardedMarkersNeverBreakTTLOrder (red before, models the captured API order for both logins), TestForwardsNoCacheMarker, TestCutsCacheMarkersOnEveryMessage, TestBodyWithoutCacheMarkerPassesThroughUntouched in claudebridge_test.go. NOT done: no live Ryzen run through the installed bridge (needs the orchestrator); the real Anthropic API was never called, the 400 text comes from Cheng's runs ~/.cache/claude-retest/r1-r3.jsonl.
