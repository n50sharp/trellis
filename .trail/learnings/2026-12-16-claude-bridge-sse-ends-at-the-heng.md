---
title: Claude bridge SSE ends at the first message native streams
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_9f9f06c2
cost: { minutes: 17, tokens: 147584 }
id: l-a56c14f2
scope: repo
status: active
src: agent
touches:
  - core/internal/claudebridge/claudebridge_test.go
  - core/internal/claudebridge/sse.go
  - core/internal/claudebridge/testdata/error-model-not-found.jsonl
  - core/internal/claudebridge/testdata/error-not-logged-in.jsonl
  - core/internal/claudebridge/testdata/fake-claude.sh
  - core/internal/claudebridge/testdata/max-tokens.jsonl
  - core/internal/claudebridge/testdata/text-tool-use.jsonl
  - core/internal/claudebridge/testdata/text.jsonl
  - core/internal/claudebridge/testdata/thinking-text.jsonl
  - core/internal/claudebridge/claudebridge.go
---

## Decided
WriteSSE (core/internal/claudebridge/sse.go) re-emits native's stream_event events as they are and holds message_delta and message_stop until the end. Usage comes from the result line, except when native goes on to another generation: then the first message's own message_delta usage is used and native is killed. Nothing is written before message_start, so egress (card 3) can still answer an early *Error with its HTTP status; after that an *Error is also written as an SSE error event.

## Tried and ruled out
Waiting for the result line on every request: recorded on claude 2.1.346, a reply cut at max_tokens makes native send three more upstream requests (despite --max-turns 1 and CLAUDE_CODE_MAX_RETRIES=0) and end in an error result with the four requests' usage summed. That would turn every output-cap cut (K36) into a failure and bill four times.
Treating is_error as failure: a successful tool call ends in subtype error_max_turns with is_error true.
Mapping errors from api_error_status alone: not logged in has api_error_status null, only error authentication_failed on the assistant line.

## Watch out
The fixtures in testdata/*.jsonl are real recordings with system and rate_limit_event lines blanked. The rejected-window line in the tests is hand-written, no real rejected rate_limit_event was recorded.
Seen while recording, not handled here: a request with thinking {type: disabled} in the extra body gets 400 'clear_thinking_20251015 strategy requires thinking to be enabled or adaptive' from native 2.1.346 (it worked with context_management {edits: []} added). Card 3 or 6 must decide what the bridge sends when reasoning is off.
The kill on max_tokens is at message_stop, so native may already have sent its resume request; no relay stops it upstream.
Not wired to egress or HTTP yet.
