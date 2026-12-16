---
title: "Claude subscription bridge runs claude -p once per request, replays history with zero-turn acks"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_b4470f24
cost: { minutes: 17, tokens: 174880 }
id: l-1b7acc2c
scope: repo
status: active
src: agent
touches:
  - core/internal/claudebridge/claudebridge.go
  - core/internal/claudebridge/claudebridge_test.go
  - core/internal/claudebridge/testdata/fake-claude.sh
---

Decided: core/internal/claudebridge (K54 card 1) is a Go port of the Hermes plugin's behaviour (directsdk.py prepare_history, argv L1222, env rules, replay loop L1305-1320), never its code. Bridge.Run(ctx, body) parses an Anthropic Messages body (parseRequest), waits for one of 4 places (Bridge.slots), spawns claude in its own process group (group_unix.go Setpgid + kill(-pgid); group_windows.go CREATE_NEW_PROCESS_GROUP + taskkill /F /T), writes frames where every user frame but the last carries shouldQuery:false and must be answered by a result with num_turns 0 before the next frame (else ErrReplay), marks the last user frame text_not_typed, closes stdin, and returns a Stream. One-request admission without the plugin's HTTP relay: the stream ends at native's FIRST result line, stop() kills the group, later lines are drained and dropped; the result line is not sent on Events, Stream.Wait returns it (usage). childEnv drops every inherited ANTHROPIC_* and CLAUDE_CODE_* name (keys, base URL, Bedrock/Vertex/Foundry switches, OAuth token, effort/extra-body overrides) and sets fixedEnv: CLAUDE_CODE_ENTRYPOINT=kheira (G7 own caller name), CLAUDE_CODE_DISABLE_ARTIFACT=1, quiet traffic, no native retries/compaction/memory/CLAUDE.md/file mentions; max_tokens -> CLAUDE_CODE_MAX_OUTPUT_TOKENS. Request fields other than model/messages/system/stream/metadata (tools, max_tokens, thinking, output_config...) go to CLAUDE_CODE_EXTRA_BODY in a private settings.json; system goes to system.md; --session-id is a v4 uuid from sha256(system + first message) so one conversation keeps one native session (cache prefix). cwd is the caller's stable workDir, not the per-request temp dir, for the same cache reason. Ruled out: the plugin's loopback relay (card says no HTTP; egress refuses loopback dials anyway), tool-id normalisation (pi-ai's anthropic provider already sends valid ids), the inert MCP tool server (--mcp-config is an empty server list). Watch out / NOT done: tools reach native only through CLAUDE_CODE_EXTRA_BODY; whether native needs an MCP inventory to accept tool_use names is unverified until card 6 live qualification. Native's per-request annotations are not rewritten back (the plugin does that in its relay), so cache reads may be lower than Hermes'. No SSE (card 2), no egress profile or timeout (card 3; Run has no timeout of its own, the caller's ctx is the timeout), no error-to-status mapping (card 5; sentinels ErrNotInstalled, ErrBadRequest, ErrReplay are the hooks). Tests: claudebridge_test.go with testdata/fake-claude.sh (bash; !windows build tag), which checks with read -t 0 that no frame arrives before its ack.
