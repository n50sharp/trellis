---
title: Claude subscription requests are answered inside the core egress proxy
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_e72acbe2
cost: { minutes: 4, tokens: 161597 }
id: l-313bdab4
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/serve_egress.go
  - core/internal/egress/bridge.go
  - core/internal/egress/config.go
  - core/internal/egress/egress.go
  - core/cmd/trellisd/serve_egress_test.go
  - core/internal/egress/egress_test.go
---

## Decided
- A [profile.<name>] with kind = "claude-bridge" (no base_url, no secret, model = true implied, timeout_s default 900) is answered by claudebridge through bridgeTransport, an http.RoundTripper set as the client's Transport in Handler.serve (core/internal/egress/bridge.go). Why a RoundTripper: policy, the budget gate, the profile timeout and the redacting stream loop stay one code path.
- Policy decides on the pseudo-host claude-cli. Only POST /v1/messages reaches the bridge; anything else on the profile is 404, otherwise /v1/messages/count_tokens or a model-list probe could be sent to the CLI path.
- A claudebridge.Error before the first SSE write is the HTTP status (ResetsAt goes out as Anthropic-Ratelimit-Unified-Reset); after it, WriteSSE has already written an error event and the stream closes cleanly. Any other error after the first write cuts the stream.
- provider.setup gives 120 s only to a new profile; setting an existing one up again keeps its parsed timeout_s (providerBackend in core/cmd/trellisd/serve_egress.go).
## Tried and ruled out
- base_url = http://127.0.0.1:port: DefaultClient refuses loopback dials outside open mode.
## Watch out
- Not done here: nothing writes [profile.claude] yet (card 4), no owner-facing error messages (card 5), no run against a real claude (card 6), and no policy rule was added for host claude-cli, so outside prototype open mode the node policy has to permit it.
- ProviderBackend.Show("") returns the first model profile by name; a bridge profile is a model profile, so [profile.claude] will sort before [profile.nous] there. Unchanged in this card; card 4 has to decide what Welcome shows.
- The bridge's working directory is the folder that holds egress.toml.
