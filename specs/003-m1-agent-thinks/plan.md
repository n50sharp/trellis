# Plan 003: MVP-M1 sprint 3

## Stack
- Core: Go 1.27, `CGO_ENABLED=0`, `golang.org/x/sys`; no new Go modules (AES-GCM, HKDF from the standard
  library; DPAPI via `crypt32.dll` lazy calls; TOML: reuse the parser already used for `sandbox.toml`).
- Aux: Node 26 with native type stripping (no build step), pnpm workspace. Pi packages pinned to **1.5.2**, vendored
  as tarballs in `aux/vendor/pi/` (`pi-ai`, `pi-agent-core`, `pi-schema`, `pi-telemetry`; MIT) and forced by
  `pnpm.overrides`. Their third-party deps are locked in `aux/pnpm-lock.yaml`. Builders never install packages.
- New core packages: `core/internal/vault`, `core/internal/egress`. Core API gains `secret.*`, `net.request` (HTTP on
  the same endpoint, design 2.1), `proc.launch` / `proc.signal` / `proc.list` for `kind: agent`.
- New aux packages: `@trellis/tools`, `@trellis/agent-runtime` (`trellis-agent` process), `@trellis/cli`
  (`trellis`), plus `aux/spikes/x1-pi-socket`. `aux-node` grows the `aux.v1` local API (A1).

## How the pieces talk (contract in `schema/v1/aux-api.json`, written before wave 1)
```
trellis (CLI) --aux.v1 JSON-RPC--> trellis-aux (aux socket)
trellis-aux  --core.v1 proc.launch{kind:agent}--> trellisd --launches--> trellis-agent (agent user, sandboxed)
trellis-aux  <--agent bus (JSON-RPC relayed by trellisd: bus.attach / bus.connect)--> trellis-agent
trellis-agent --core.v1 on its own socket--> ledger.append, policy.decide, net.request (model + web fetch)
trellisd (egress) --HTTPS + injected key--> model provider
```
- **Agent bus (changed 2026-11-21, brokered by the core).** Node cannot set a named-pipe DACL (its pipe server
  gives Everyone read only, so an agent user cannot write) and has no SO_PEERCRED, so aux cannot own a checked bus
  socket. Instead aux sends `bus.attach {agent, launch_id}` on a new core connection and the agent sends
  `bus.connect {}` on a new connection to its own core endpoint; after the `{ok:true}` reply the core relays raw
  bytes between the two (aux.v1 bus JSON-RPC, one object per line) and never reads them. Identity comes from the
  core endpoints that already check uid/SID and launch pid. No bus socket, no `TRELLIS_AUX_BUS`, no bind. Card T024b.
- **Model calls.** pi-ai takes a per-request `fetch`; the agent passes a fetch that speaks HTTP/1.1 to its core
  socket (`node:http` `socketPath`, works for Unix sockets and named pipes) at `/egress/<profile>/...`. The core
  checks `net.request` policy on the profile host, injects the key, streams the response back.
- **Ledger first.** The agent appends `user_msg`, `tool_call`, `tool_result`, `assistant_msg`, `usage`,
  `model_change`, `guard_notice` before streaming them to aux; a restarted agent rebuilds the session from
  `ledger.read`.

## Test environments
Same as sprint 2: privileged suites in a throwaway Ubuntu 24.04 LXD system container (`scripts/priv-linux.sh`) and
on Ryzen (Windows 11) as LocalSystem with Bitdefender and Trend Micro on. Fake model upstreams are local Node
servers; in the e2e they listen on a non-loopback address with a test hostname, because the default policy forbids
loopback egress (golden cases 41-43).

## Waves (cards in a wave run in parallel; the next wave starts after the previous one merges)
- **Wave 0 (orchestrator, done before cards):** vendored Pi, workspace skeleton packages, event kinds `secret.used`,
  `secret.changed`, `proc.signaled`, the `aux.v1` and agent-bus contract.
- **Wave 1:** S4 spike X1 (pi-ai over the core socket and named pipe, Anthropic and OpenAI formats, streaming and
  tool calls). T022 vault + `ctl secret`. T023 egress proxy + `net.request`. T024 `proc.launch/signal/list` for
  agents with the bus binding. T025 `@trellis/tools` registry, built-ins and loop guard.
- **Wave 2:** T026 `trellis-agent` runtime on pi-agent-core (models via X1, tools via T025, ledger first, caps,
  error classifier, usage and cost, model catalog and profile file). T027 `aux.v1` in aux-node (agents, chat,
  sessions, models, events) and the agent bus server.
- **Wave 3:** T028 `trellis` CLI. T029 end-to-end acceptance suite (the eight scenarios) on Linux and Windows.

## Builder and review
Factory: wave 1 on Claude, T026 and T027 on agy (owner 2026-11-21, spreading token use), reach reviews, orchestrator merges after
`scripts/ci.sh` and, for cards with OS code, after the real-host runs. Every card with Windows code gets a Ryzen
LocalSystem run while it is in review.

## Risks
- Core size: Windows core is 15,431 of 17,000 lines; vault + egress + proc methods are estimated at 1,500 to 2,000.
  If a merge would pass 17,000, merges hold and the owner decides (raise or trim), as in sprint 2.
  Owner 2026-11-21: raised to 22,000 per OS for M1 (T023 would have made 17,471); ceiling 40,000 unchanged.
- pi-ai providers may not all accept a custom `fetch` (its docs say some adapters reject it); X1 tests exactly the
  two adapters M1 needs (`anthropic-messages`, `openai-completions`). If one fails, T023 adds a plain HTTP form.
- Named pipes with `node:http` `socketPath` on Windows: covered by X1 on Ryzen before T026 starts.

## What comes after
Sprint 4: memory (E03, spike M1 embedding model, X2 on Windows), skills (E02-S01..S03, S09), context compiler,
compaction, capsules, history search, needle test (E08-S02..S06), background model lanes (E06-S07).
Sprint 5: cron (E06-S02), outside-workspace escalation and approvals (E05-S06, S07), budgets and fallback chains
(E20-S02, S05), file checkpoints (E04-S05), audit view (E22-S02), then the 7-day exit test on both OSes.
