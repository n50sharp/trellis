---
title: cu19 bridge rename keeps JSON field order
author: dev
date: 2026-12-21
branch: cu19-mcp-prefix
id: l-e98da2b8
scope: repo
status: active
src: agent
---

Watch out: renaming tool names by decoding a tool/block into a map and re-marshalling reorders keys and breaks byte-for-byte tests (TestFramesReplayAndArgv, TestBodyWithoutCacheMarkerPassesThroughUntouched). Use replaceJSONString in core/internal/claudebridge/claudebridge.go to swap only the name value in place; reply stream events may re-encode since only the tool_use name is read.
