---
title: "claude bridge: forward at most one cache_control block"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_c5f5373d
cost: { minutes: 16, tokens: 102295 }
id: l-9cb70e76
scope: repo
status: active
src: agent
touches:
  - core/internal/claudebridge/claudebridge_test.go
  - core/internal/claudebridge/claudebridge.go
---

Decided: parseRequest now calls capCacheMarkers (core/internal/claudebridge/claudebridge.go, const forwardedMarkers = 1). It cuts the cache_control key from the OLDEST marked tool/message block until one is left; a body with one or none is passed byte for byte; text and all other fields are untouched. Cause (verified with the real claude CLI 2.1.346 against a local capture server, argv as in argv()): native puts 3 cache_control blocks of its own on every request (2 system blocks, trailing environment system message), the API takes 4, and the bridge forwards pi-ai's last-tool marker (extra body via CLAUDE_CODE_EXTRA_BODY) and last-message marker (raw frames) = 5 -> 400 'A maximum of 4 blocks with cache_control may be provided. Found 5.' Ruled out: the card lead 'frames carry at most 4' is NOT enough, because native's 3 are added on top; the system blocks are not the cause (parseRequest keeps only their text). Watch out: the 3 is native's behaviour on 2.1.346 (Linux); the Ryzen CLI version is not verified, but Ryzen showed 'Found 5' = 3 + 2, same count. If a native release adds more markers, lower forwardedMarkers (0 is safe: native already marks the last message). Only a block's own top-level cache_control is counted; markers nested inside tool_result content are not seen. sessionID is still hashed from the first frame before the cut, so a one-message body (marker on frame 0) and its later longer history get different ids; pre-existing, not changed. Not done: no live run through the installed bridge on Ryzen yet (needs orchestrator).
